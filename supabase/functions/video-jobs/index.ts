// ============================================================================
// video-jobs — videos that are sent straight to storage and prepared in the background,
// so they can be up to three minutes long and the app can be closed meanwhile.
//
//   start   (signed in)      → a link to send the video to, and how much of it is kept
//   finish  (signed in)      → it's all there: queue it for preparing
//   done    (the worker)     → prepared: run the safety check, then post it
//   failed  (the worker)     → couldn't be prepared
//   sweep   (every minute)   → anything uploaded after the app closed, or stuck
//
// Deployed with --no-verify-jwt: the worker and the database sign their own calls, and
// signed-in callers are checked here.
// ============================================================================
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4';

import { r2CopyFromStorage, r2Put } from '../_shared/r2.ts';
import { reportError, withSentry } from '../_shared/sentry.ts';
import { config } from '../media-pipeline/config.ts';
import { buildSuggestions, fromBase64 } from '../media-pipeline/process.ts';
import { stubScanner } from '../media-pipeline/csam.ts';
import {
  downloadObject, recordVerdict, removeObjects, SERVING_BUCKET, serviceClient, STAGING_BUCKET, userClient,
} from '../media-pipeline/storage.ts';
import type { TranscodeResult } from '../media-pipeline/video.ts';
import { scanAndLabel, scanFrames } from '../media-pipeline/vision.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const WORKER_URL = (Deno.env.get('TRANSCODER_URL') ?? '').replace(/\/$/, '');
const WORKER_SECRET = Deno.env.get('TRANSCODER_SECRET') ?? '';
const WEBHOOK_SECRET = Deno.env.get('PUSH_WEBHOOK_SECRET') ?? '';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
function inBackground(p: Promise<unknown>): void {
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
  else p.catch(() => {});
}

type Job = { id: string; user_id: string; status: string; max_seconds: number; attempts: number; result: unknown };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}
const stagingPath = (j: { id: string; user_id: string }) => `${j.user_id}/${j.id}.orig`;

Deno.serve(withSentry('video-jobs', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const input = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!input) return json({ error: 'bad_request' }, 400);
  const svc = serviceClient();
  const auth = req.headers.get('Authorization') ?? '';

  switch (input.action) {
    case 'sweep':
      if (!same(WEBHOOK_SECRET, req.headers.get('x-webhook-secret') ?? '')) return json({ error: 'unauthorized' }, 401);
      return await sweep(svc);
    case 'done':
    case 'failed':
      if (!same(`Bearer ${WORKER_SECRET}`, auth) || !WORKER_SECRET) return json({ error: 'unauthorized' }, 401);
      return await settle(svc, input);
  }

  const id = String(input.id ?? '');
  if (!UUID.test(id)) return json({ error: 'bad_request' }, 400);
  if (!auth.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401);
  const caller = userClient(auth.slice(7));
  const { data: who, error: authErr } = await caller.auth.getUser();
  if (authErr || !who?.user) return json({ error: 'unauthorized' }, 401);
  const uid = who.user.id;

  switch (input.action) {
    case 'start': return await start(svc, caller, uid, id.toLowerCase());
    case 'finish': {
      const { data: job } = await svc.from('video_jobs').select('id, user_id').eq('id', id).maybeSingle();
      if (!job || job.user_id !== uid) return json({ error: 'not_found' }, 404);
      await begin(svc, id);
      const { data: now } = await svc.from('video_jobs').select('status').eq('id', id).maybeSingle();
      return json({ status: now?.status });
    }
    default: return json({ error: 'bad_request' }, 400);
  }
}));

async function start(svc: SupabaseClient, caller: SupabaseClient, uid: string, id: string): Promise<Response> {
  // Two-step login and suspensions are enforced by the database on the caller's own calls.
  const { data: known, error: readErr } = await caller.from('video_jobs').select('id').eq('id', id).maybeSingle();
  if (readErr) return json({ error: 'unauthorized' }, 403);
  if (!known) {
    const { data: allowed, error } = await caller.rpc('claim_media_upload_slot', {
      _max: config.limits.uploadsPerHour, _window_seconds: 3600,
    });
    if (error) return json({ error: 'rate_limit_check_failed' }, 500);
    if (!allowed) return json({ error: 'rate_limited' }, 429);
  }
  const { data, error } = await svc.rpc('start_video_job', { _id: id, _uid: uid });
  if (error) return json({ error: error.message }, error.message.includes('not authorised') ? 403 : 500);
  const job = data as Job;
  if (job.status !== 'uploading') return json({ status: job.status, max_seconds: job.max_seconds });
  // Already here (the app was closed before it heard): get on with it rather than send it again.
  if (known) {
    const { data: here } = await svc.storage.from(STAGING_BUCKET).list(uid, { search: `${id}.orig`, limit: 1 });
    if (here?.length && await begin(svc, id)) return json({ status: 'processing', max_seconds: job.max_seconds });
  }
  const { data: link, error: linkErr } = await svc.storage.from(STAGING_BUCKET)
    .createSignedUploadUrl(stagingPath(job), { upsert: true });
  if (linkErr || !link) return json({ error: 'storage' }, 500);
  return json({ status: job.status, max_seconds: job.max_seconds, upload_url: link.signedUrl });
}

/** Claim it and hand it to the worker's queue. Does nothing if it isn't ready to be. */
async function begin(svc: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await svc.rpc('begin_video_job', { _id: id });
  const job = data as Job | null;
  if (error || !job?.id) return false;
  try {
    const res = await fetch(`${WORKER_URL}/enqueue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${WORKER_SECRET}` },
      body: JSON.stringify({
        jobId: job.id, userId: job.user_id, stagingPath: stagingPath(job),
        maxSeconds: job.max_seconds, attempt: job.attempts,
        callbackUrl: `${Deno.env.get('SUPABASE_URL')}/functions/v1/video-jobs`,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`enqueue ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return true;
  } catch (e) {
    // Back to waiting: the next sweep tries again.
    await svc.from('video_jobs').update({ status: 'uploading', attempts: Math.max(0, job.attempts - 1) })
      .eq('id', id).eq('status', 'processing');
    console.error('[video-jobs] enqueue failed:', e);
    await reportError(e, { stage: 'enqueue' });
    return false;
  }
}

async function settle(svc: SupabaseClient, input: Record<string, unknown>): Promise<Response> {
  const id = String(input.jobId ?? '');
  if (!UUID.test(id)) return json({ error: 'bad_request' }, 400);
  const { data: job } = await svc.from('video_jobs').select('*').eq('id', id).maybeSingle() as { data: Job | null };
  if (!job || job.status !== 'processing') return json({ ok: true, ignored: true });
  const finish = async (status: string, result: unknown) => {
    const { error } = await svc.rpc('finish_video_job', { _id: id, _status: status, _result: result });
    if (error) throw new Error(`finish: ${error.message}`);
    await removeObjects(svc, STAGING_BUCKET, [stagingPath(job)]);
  };
  if (input.action === 'failed') {
    await finish('failed', null);
    return json({ ok: true });
  }

  const t = input.result as TranscodeResult;
  // Only ever this job's own files, whatever the message says.
  const mediaPath = `${job.user_id}/${job.id}.mp4`;
  const posterPath = `${job.user_id}/${job.id}_thumb.jpg`;
  const drop = () => removeObjects(svc, SERVING_BUCKET, [mediaPath, posterPath]);

  const poster = await downloadObject(svc, SERVING_BUCKET, posterPath);
  const frames = t.frames ?? [];
  const [vision, whole] = await Promise.all([scanAndLabel(poster), scanFrames(frames)]);
  let rejected = vision.decision === 'reject' || whole.decision === 'reject';
  if (!rejected) {
    for (const picture of [poster, ...frames.map(fromBase64)]) {
      const csam = await stubScanner.scan(picture, { userId: job.user_id, mime: 'image/jpeg' });
      if (csam.status === 'reject') { rejected = true; break; }
    }
  }
  if (rejected) {
    await drop();
    await finish('rejected', null);
    return json({ ok: true, status: 'rejected' });
  }
  const moderationStatus = vision.decision === 'flag' || whole.decision === 'flag' ? 'flagged' : 'approved';
  await recordVerdict(svc, mediaPath, job.user_id, moderationStatus, t.durationSeconds);
  const suggestions = await buildSuggestions(svc, { gps: null, takenAt: null }, vision.landmarks, vision.labels);
  await finish('ready', {
    media_type: 'video', media_url: mediaPath, thumbnail_url: posterPath,
    moderation_status: moderationStatus, width: t.width, height: t.height,
    duration_seconds: t.durationSeconds, suggestions,
  });
  inBackground(Promise.all([
    r2CopyFromStorage(svc, mediaPath, 'video/mp4'),
    r2Put(svc, posterPath, poster, 'image/jpeg', poster.byteLength),
  ]));
  return json({ ok: true, status: 'ready' });
}

async function sweep(svc: SupabaseClient): Promise<Response> {
  const { data: gone } = await svc.rpc('expire_video_jobs');
  const old = (gone ?? []) as { id: string; user_id: string }[];
  await removeObjects(svc, STAGING_BUCKET, old.map(stagingPath));
  const { data: due } = await svc.rpc('due_video_jobs');
  let started = 0;
  for (const id of (due ?? []) as string[]) if (await begin(svc, id)) started++;
  return json({ started, expired: old.length });
}

/** Constant-time: how long a refusal takes says nothing about the secret. */
function same(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
