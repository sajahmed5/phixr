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
//
// Longer videos come through a queue instead (Cloud Tasks), because they take minutes:
//   POST /enqueue  (shared secret)  puts the job in the queue and answers at once
//   POST /run      (signed task)    does the work, then calls the platform back
// ============================================================================
import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const exec = promisify(execFile);

const PORT = process.env.PORT || 8080;
const SECRET = process.env.TRANSCODER_SECRET || '';
const STAGING_BUCKET = 'media-staging';
const SERVING_BUCKET = 'media';
const MAX_SECONDS = Number(process.env.MAX_VIDEO_SECONDS || 60);
// The most a queued job may ask for, whatever it says.
const MAX_LONG_SECONDS = Number(process.env.MAX_LONG_VIDEO_SECONDS || 300);
// projects/<project>/locations/<region>/queues/<queue>, and this service's own address.
const TASKS_QUEUE = process.env.TASKS_QUEUE || '';
const SELF_URL = (process.env.SELF_URL || '').replace(/\/$/, '');
const MAX_TASK_TRIES = Number(process.env.MAX_TASK_TRIES || 3);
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
// Sixty keeps it at every three seconds for a three-minute video.
const FRAME_EVERY = Number(process.env.SAFETY_FRAME_SECONDS || 3);
const MAX_EVEN_FRAMES = Number(process.env.SAFETY_MAX_FRAMES || 60);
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

// A queued upload hasn't been looked at by anyone yet. It has to be an MP4 or MOV: a playlist
// dressed up as a video could make ffmpeg open other files and addresses.
async function requireMovie(file) {
  const f = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(12), 0, 12, 0);
    if (bytesRead < 12 || buffer.toString('latin1', 4, 8) !== 'ftyp') throw new Error('not a movie file');
  } finally {
    await f.close();
  }
}

async function transcode({ stagingPath, userId, mediaId, maxSeconds = MAX_SECONDS, keepStaging = false }) {
  const dir = await mkdtemp(join(tmpdir(), 'fame-'));
  const inFile = join(dir, 'in');
  const outFile = join(dir, 'out.mp4');
  const posterFile = join(dir, 'poster.jpg');
  try {
    // 2. download raw upload
    const link = await supabase.storage.from(STAGING_BUCKET).createSignedUrl(stagingPath, 600);
    if (link.error || !link.data) throw new Error(`download failed: ${link.error?.message}`);
    const dl = await fetch(link.data.signedUrl);
    if (!dl.ok || !dl.body) throw new Error(`download failed: ${dl.status}`);
    await pipeline(Readable.fromWeb(dl.body), createWriteStream(inFile));
    if (keepStaging) await requireMovie(inFile);

    // 3. transcode: H.264, length cap, strip metadata, downscale to 1080p, cap fps + bitrate, faststart
    await exec('ffmpeg', [
      '-y', '-protocol_whitelist', 'file', ...(keepStaging ? ['-f', 'mov'] : []), '-i', inFile,
      '-t', String(maxSeconds),
      '-map_metadata', '-1',
      '-vf', SCALE,
      '-fpsmax', String(MAX_FPS),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-maxrate', `${MAX_KBPS}k`, '-bufsize', `${MAX_KBPS * 2}k`,
      '-movflags', '+faststart',
      '-c:a', 'aac', '-b:a', '128k',
      outFile,
    ], { maxBuffer: 1024 * 1024 * 16 });
    await rm(inFile, { force: true }); // the disk is memory here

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

    // 6. drop staging (a queued job keeps it until the platform has accepted the result)
    if (!keepStaging) await supabase.storage.from(STAGING_BUCKET).remove([stagingPath]).catch(() => {});

    return { mediaPath, posterPath, durationSeconds: meta.duration, width: meta.width, height: meta.height, frames };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Queued jobs.
// ---------------------------------------------------------------------------
const sign = (body) => createHmac('sha256', SECRET).update(body).digest('hex');
function equal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const JOB_ID = /^[0-9a-f-]{36}$/;

async function enqueue(job) {
  if (!TASKS_QUEUE || !SELF_URL) throw new Error('queue not configured');
  const tokenRes = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
  });
  if (!tokenRes.ok) throw new Error(`token ${tokenRes.status}`);
  const { access_token } = await tokenRes.json();
  const body = JSON.stringify(job);
  const res = await fetch(`https://cloudtasks.googleapis.com/v2/${TASKS_QUEUE}/tasks`, {
    method: 'POST',
    headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      task: {
        // Named, so the same attempt can't be queued twice.
        name: `${TASKS_QUEUE}/tasks/${job.jobId}-${job.attempt}-${job.enqueuedAt}`,
        dispatchDeadline: '1200s',
        httpRequest: {
          httpMethod: 'POST',
          url: `${SELF_URL}/run`,
          // Signed rather than carrying the secret, which would sit in the queue.
          headers: { 'content-type': 'application/json', 'x-task-signature': sign(body) },
          body: Buffer.from(body).toString('base64'),
        },
      },
    }),
  });
  if (!res.ok && res.status !== 409) throw new Error(`tasks ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

async function report(job, body) {
  const res = await fetch(job.callbackUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({ jobId: job.jobId, ...body }),
  });
  if (!res.ok) throw new Error(`callback ${res.status}`);
}

async function run(job) {
  const started = Date.now();
  const result = await transcode({
    stagingPath: job.stagingPath,
    userId: job.userId,
    mediaId: job.jobId,
    maxSeconds: Math.min(Number(job.maxSeconds) || MAX_SECONDS, MAX_LONG_SECONDS),
    keepStaging: true,
  });
  console.log(JSON.stringify({ event: 'prepared', seconds: result.durationSeconds, frames: result.frames.length, ms: Date.now() - started }));
  await report(job, { action: 'done', result });
}

const server = http.createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
  if (req.method !== 'POST') return send(405, { error: 'method_not_allowed' });

  // 1. auth: the shared secret, or (for a queued task) a signature made with it
  const isRun = req.url === '/run';
  const auth = req.headers['authorization'] || '';
  if (!SECRET || (!isRun && !equal(auth, `Bearer ${SECRET}`))) return send(401, { error: 'unauthorized' });

  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1_000_000) req.destroy(); });
  req.on('end', async () => {
    if (isRun && !equal(String(req.headers['x-task-signature'] || ''), sign(raw))) return send(401, { error: 'unauthorized' });
    let input;
    try { input = JSON.parse(raw); } catch { return send(400, { error: 'bad_request' }); }

    if (isRun || req.url === '/enqueue') {
      if (!JOB_ID.test(input.jobId || '') || !input.userId || !input.stagingPath || !input.callbackUrl) return send(400, { error: 'missing_fields' });
    }
    if (req.url === '/enqueue') {
      try {
        await enqueue({ ...input, enqueuedAt: Date.now() });
        return send(202, { ok: true });
      } catch (e) {
        console.error('[enqueue] failed:', e);
        return send(500, { error: 'enqueue_failed', message: String(e?.message ?? e) });
      }
    }
    if (isRun) {
      try {
        await run(input);
        return send(200, { ok: true });
      } catch (e) {
        console.error('[run] failed:', e);
        // Anything but a 2xx makes the queue try again; the last try says so instead.
        if (Number(req.headers['x-cloudtasks-taskretrycount'] || 0) + 1 < MAX_TASK_TRIES) return send(500, { error: 'failed' });
        try { await report(input, { action: 'failed' }); } catch (e2) { console.error('[run] report failed:', e2); }
        return send(200, { ok: false });
      }
    }

    if (!input.stagingPath || !input.userId || !input.mediaId) return send(400, { error: 'missing_fields' });
    try {
      const result = await transcode({ stagingPath: input.stagingPath, userId: input.userId, mediaId: input.mediaId });
      send(200, result);
    } catch (e) {
      console.error('[transcode] failed:', e);
      send(500, { error: 'transcode_failed', message: String(e?.message ?? e) });
    }
  });
});
server.requestTimeout = 0; // a long video takes minutes; Cloud Run has its own limit

server.listen(PORT, () => console.log(`fame transcode worker listening on ${PORT}`));
