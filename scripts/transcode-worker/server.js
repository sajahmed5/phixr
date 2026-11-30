// ============================================================================
// Phixr video transcode worker (Cloud Run).
//
// Implements the VideoTranscoder contract that supabase/functions/media-pipeline
// hands off to (see video.ts). It:
//   1. authenticates the call with the shared TRANSCODER_SECRET,
//   2. downloads the raw upload from the private `media-staging` bucket,
//   3. transcodes to H.264 MP4 — HARD 60s cap, longest edge ≤ 1080, metadata
//      STRIPPED (GPS/location atoms included), faststart, AAC audio,
//   4. extracts a poster frame,
//   5. uploads both to the private `media` (serving) bucket,
//   6. deletes the staging object,
//   7. returns { mediaPath, posterPath, durationSeconds, width, height, frames }.
//
// `frames` are small JPEGs (base64) from all through the finished video. The platform
// (media-pipeline) scans every one for adult/CSAM content and sets moderation_status —
// this worker does not decide moderation. They travel in the answer, not through storage,
// so nothing can be swapped before they're scanned.
// ============================================================================
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const exec = promisify(execFile);

const PORT = process.env.PORT || 8080;
const SECRET = process.env.TRANSCODER_SECRET || '';
const STAGING_BUCKET = 'media-staging';
const SERVING_BUCKET = 'media';
const MAX_SECONDS = Number(process.env.MAX_VIDEO_SECONDS || 60);
// 1080p: the SHORT edge is capped (1920x1080 landscape, 1080x1920 portrait).
// Capping the width instead squashed landscape clips to 1080x608.
const MAX_EDGE = Number(process.env.MAX_VIDEO_EDGE || 1080);
// Frame-rate ceiling (60/120/240 fps phone clips → 30). Lower rates pass
// through untouched. Raise MAX_VIDEO_FPS when storage budget allows.
const MAX_FPS = Number(process.env.MAX_VIDEO_FPS || 30);
// Bitrate ceiling on top of CRF: calm clips stay well under it (CRF decides);
// only busy, high-motion clips are held down. 6 Mbps cut a 7.1 MB 5.5 s 4K
// clip to 4.5 MB (SSIM 0.919 → 0.910). Raise MAX_VIDEO_KBPS when budget allows.
const MAX_KBPS = Number(process.env.MAX_VIDEO_KBPS || 6000);
// Safety frames: one every few seconds, plus wherever the picture changes abruptly, so a
// short cut-in between the even ones is still seen.
const FRAME_EVERY = Number(process.env.SAFETY_FRAME_SECONDS || 3);
const MAX_EVEN_FRAMES = Number(process.env.SAFETY_MAX_FRAMES || 40);
const MAX_CUT_FRAMES = Number(process.env.SAFETY_MAX_CUT_FRAMES || 40);
const SCALE = `scale='if(gt(iw,ih),-2,min(${MAX_EDGE},iw))':'if(gt(iw,ih),min(${MAX_EDGE},ih),-2)'`;

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

async function probe(file) {
  const { stdout } = await exec('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:format=duration',
    '-of', 'json', file,
  ]);
  const j = JSON.parse(stdout);
  const s = j.streams?.[0] ?? {};
  return { width: Number(s.width) || 0, height: Number(s.height) || 0, duration: Number(j.format?.duration) || 0 };
}

async function safetyFrames(file, duration, dir) {
  const small = "scale='if(gt(iw,ih),-2,480)':'if(gt(iw,ih),480,-2)'";
  // At least eight, however short the video.
  const every = Math.max(Math.min(FRAME_EVERY, duration / 8), duration / MAX_EVEN_FRAMES);
  const grab = async (name, select, max) => {
    await exec('ffmpeg', [
      '-y', '-i', file, '-an',
      '-vf', `select='${select}',${small}`,
      '-fps_mode', 'vfr', '-frames:v', String(max), '-q:v', '6', join(dir, `${name}-%03d.jpg`),
    ], { maxBuffer: 1024 * 1024 * 16 });
    const files = (await readdir(dir)).filter((f) => f.startsWith(`${name}-`)).sort();
    return Promise.all(files.map(async (f) => (await readFile(join(dir, f))).toString('base64')));
  };
  // The first frame, then one each time `every` seconds have passed (the last one included).
  const even = await grab('even', `isnan(prev_selected_t)+gte(t-prev_selected_t,${every.toFixed(3)})`, MAX_EVEN_FRAMES + 1);
  // Spread out, so rapid cutting at the start can't use them all up. The first frame is
  // always taken too: with nothing to write, ffmpeg fails.
  const gap = duration / MAX_CUT_FRAMES;
  const cuts = await grab('cut', `eq(n,0)+gt(scene,0.35)*gte(t-prev_selected_t,${gap.toFixed(3)})`, MAX_CUT_FRAMES + 1);
  if (even.length === 0) throw new Error('no safety frames');
  return [...even, ...cuts];
}

async function transcode({ stagingPath, userId, mediaId }) {
  const dir = await mkdtemp(join(tmpdir(), 'fame-'));
  const inFile = join(dir, 'in');
  const outFile = join(dir, 'out.mp4');
  const posterFile = join(dir, 'poster.jpg');
  try {
    // 2. download raw upload
    const dl = await supabase.storage.from(STAGING_BUCKET).download(stagingPath);
    if (dl.error || !dl.data) throw new Error(`download failed: ${dl.error?.message}`);
    await writeFile(inFile, Buffer.from(await dl.data.arrayBuffer()));

    // 3. transcode: H.264, 60s cap, strip metadata, downscale to 1080p, cap fps + bitrate, faststart
    await exec('ffmpeg', [
      '-y', '-i', inFile,
      '-t', String(MAX_SECONDS),
      '-map_metadata', '-1',
      '-vf', SCALE,
      '-fpsmax', String(MAX_FPS),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-maxrate', `${MAX_KBPS}k`, '-bufsize', `${MAX_KBPS * 2}k`,
      '-movflags', '+faststart',
      '-c:a', 'aac', '-b:a', '128k',
      outFile,
    ], { maxBuffer: 1024 * 1024 * 16 });

    // 4. poster frame. It doubles as the grid thumbnail (shown at ~130pt), and in the deck
    //    it's only visible until the first video frame — 720 on the short edge is plenty;
    //    full 1080x1920 was ~2x the bytes for every grid cell of every video.
    await exec('ffmpeg', [
      '-y', '-i', outFile, '-frames:v', '1',
      '-vf', "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)'",
      '-q:v', '4', posterFile,
    ]);

    const meta = await probe(outFile);
    const frames = await safetyFrames(outFile, meta.duration, dir);

    // 5. upload to serving bucket
    const mediaPath = `${userId}/${mediaId}.mp4`;
    const posterPath = `${userId}/${mediaId}_thumb.jpg`;
    const up1 = await supabase.storage.from(SERVING_BUCKET).upload(mediaPath, await readFile(outFile), { contentType: 'video/mp4', upsert: true, cacheControl: '31536000' });
    if (up1.error) throw new Error(`upload mp4: ${up1.error.message}`);
    const up2 = await supabase.storage.from(SERVING_BUCKET).upload(posterPath, await readFile(posterFile), { contentType: 'image/jpeg', upsert: true, cacheControl: '31536000' });
    if (up2.error) throw new Error(`upload poster: ${up2.error.message}`);

    // 6. drop staging
    await supabase.storage.from(STAGING_BUCKET).remove([stagingPath]).catch(() => {});

    return { mediaPath, posterPath, durationSeconds: meta.duration, width: meta.width, height: meta.height, frames };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const server = http.createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
  if (req.method !== 'POST') return send(405, { error: 'method_not_allowed' });

  // 1. auth
  const auth = req.headers['authorization'] || '';
  if (!SECRET || auth !== `Bearer ${SECRET}`) return send(401, { error: 'unauthorized' });

  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1_000_000) req.destroy(); });
  req.on('end', async () => {
    let input;
    try { input = JSON.parse(raw); } catch { return send(400, { error: 'bad_request' }); }
    if (!input.stagingPath || !input.userId || !input.mediaId) return send(400, { error: 'missing_fields' });
    try {
      const result = await transcode(input);
      send(200, result);
    } catch (e) {
      console.error('[transcode] failed:', e);
      send(500, { error: 'transcode_failed', message: String(e?.message ?? e) });
    }
  });
});

server.listen(PORT, () => console.log(`fame transcode worker listening on ${PORT}`));
