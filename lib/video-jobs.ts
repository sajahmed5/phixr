import { createUploadTask, FileSystemSessionType, FileSystemUploadType } from 'expo-file-system/legacy';
import { AppState, Platform } from 'react-native';

import { isSimulatingOffline } from '@/lib/connectivity';
import { discardOutboxFiles, keepPrepared, preparedFile } from '@/lib/offline-files';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from '@/lib/supabase';
import type { PickedMedia, PipelineResult } from '@/lib/upload';
import { UploadFailed, UploadRejected } from '@/lib/upload-errors';
import type { Sending, VideoJob, VideoOutcome } from '@/lib/video-job-types';

/**
 * Videos go straight to storage and are prepared on the server, so they can be longer and
 * the app can be closed once they're going up (video_jobs; the video-jobs function).
 *
 * A video has one id throughout: made on the phone, it becomes the job's id and the post's.
 * Sending is one thing however many places ask for it: the composer starts it, and the
 * outbox carries on with the same one if Post was pressed before it finished.
 */

export type { Sending, VideoJob, VideoOutcome, VideoStage } from '@/lib/video-job-types';

// ---------------------------------------------------------------------------
// What the screens show
// ---------------------------------------------------------------------------
let jobs: VideoJob[] = [];
const listeners = new Set<() => void>();
export const getVideoJobs = (): VideoJob[] => jobs;
export function subscribeVideoJobs(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
function put(id: string, patch: Partial<VideoJob>): void {
  const now = jobs.find((j) => j.id === id);
  const next: VideoJob = {
    id, ownerId: null, stage: 'preparing', progress: 0, sentBytes: 0, totalBytes: 0, handed: false, outcome: null,
    ...now, ...patch,
  };
  jobs = now ? jobs.map((j) => (j.id === id ? next : j)) : [...jobs, next];
  listeners.forEach((l) => l());
}
export function forgetVideoJob(id: string): void {
  if (!jobs.some((j) => j.id === id)) return;
  jobs = jobs.filter((j) => j.id !== id);
  listeners.forEach((l) => l());
}

// ---------------------------------------------------------------------------
// Talking to the server
// ---------------------------------------------------------------------------
type Row = { status: string; result: PipelineResult | null; handled: boolean };

async function readJob(id: string): Promise<Row | null> {
  const { data, error } = await supabase.from('video_jobs').select('status, result, handled').eq('id', id).maybeSingle();
  if (error) throw new UploadFailed('No connection.');
  return data as Row | null;
}

async function call(ownerId: string, action: 'start' | 'finish', id: string): Promise<{ status?: string; upload_url?: string }> {
  if (isSimulatingOffline()) throw new UploadFailed('No connection.');
  const { data } = await supabase.auth.getSession();
  // Never under an account it wasn't made in.
  if (data.session?.user.id !== ownerId) throw new UploadFailed('Started on your other account.');
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/video-jobs`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${data.session.access_token}`,
      },
      body: JSON.stringify({ action, id }),
    });
  } catch {
    throw new UploadFailed('No connection.');
  }
  const body = (await res.json().catch(() => ({}))) as { status?: string; upload_url?: string };
  if (res.ok) return body;
  if (res.status === 429) {
    throw new UploadFailed('You’ve uploaded a lot this hour. Try again in a little while.', true, true);
  }
  throw new UploadFailed('Couldn’t upload the video. Try again.');
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------
const sending = new Map<string, Sending>();
/** One video is made ready at a time: it's heavy work for a phone. */
let making: Promise<unknown> = Promise.resolve();

/** Start sending it, or join the send already going. */
export function sendVideo(
  media: PickedMedia,
  ownerId: string,
  prepare: (media: PickedMedia, onProgress: (f: number) => void) => Promise<PickedMedia>,
): Sending {
  const id = media.jobId!;
  const going = sending.get(id);
  if (going) return going;

  let cancelled = false;
  let stop: (() => void) | null = null;
  const check = () => {
    if (cancelled) throw new UploadFailed('Cancelled.');
  };
  let markStarted!: () => void;
  let markNotStarted!: (e: unknown) => void;
  const started = new Promise<void>((yes, no) => {
    markStarted = yes;
    markNotStarted = no;
  });

  const run = async () => {
    put(id, { ownerId, stage: 'preparing', progress: 0, outcome: null });
    const known = await readJob(id);
    check();
    if (known?.status === 'rejected') throw new UploadRejected('content_policy');
    if (known?.status === 'processing' || known?.status === 'ready') {
      markStarted();
      put(id, { stage: 'processing', progress: 1 });
      return;
    }

    // Made ready once, and kept until it's sent, so a retry goes straight to uploading.
    let uri = preparedFile(id);
    if (!uri) {
      const mine = making.then(async () => {
        check();
        const out = await prepare(media, (f) => put(id, { progress: f }));
        uri = keepPrepared(id, out.uri, out.uri !== media.uri);
      });
      making = mine.catch(() => {});
      await mine;
    }
    check();

    const begun = await call(ownerId, 'start', id);
    check();
    markStarted();
    if (begun.status === 'rejected') throw new UploadRejected('content_policy');
    if (!begun.upload_url) {
      put(id, { stage: 'processing', progress: 1 });
      return;
    }

    put(id, { stage: 'uploading', progress: 0 });
    const task = createUploadTask(
      begun.upload_url,
      uri!,
      {
        httpMethod: 'PUT',
        uploadType: FileSystemUploadType.BINARY_CONTENT,
        // Carries on if the app is left (iPhone); Android always does while it's running.
        sessionType: FileSystemSessionType.BACKGROUND,
        headers: { 'content-type': 'video/mp4', 'x-upsert': 'true' },
      },
      ({ totalBytesSent, totalBytesExpectedToSend }) => {
        if (!cancelled && totalBytesExpectedToSend > 0) {
          put(id, {
            progress: totalBytesSent / totalBytesExpectedToSend,
            sentBytes: totalBytesSent,
            totalBytes: totalBytesExpectedToSend,
          });
        }
      },
    );
    stop = () => void task.cancelAsync().catch(() => {});
    let res;
    try {
      res = await task.uploadAsync();
    } catch {
      throw new UploadFailed(cancelled ? 'Cancelled.' : 'Network error during upload.');
    }
    stop = null;
    check();
    if (!res || res.status < 200 || res.status >= 300) {
      // Storage answers a file over its limit with 400 and says so in the body.
      const tooBig = res?.status === 413 || /"?statusCode"?:\s*"?413|maximum allowed size/i.test(res?.body ?? '');
      throw new UploadFailed(tooBig ? 'This video is too large to upload.' : 'Upload failed. Try again.', !tooBig);
    }
    put(id, { stage: 'processing', progress: 1 });
    // If this doesn't get through, the server notices the video within a minute anyway.
    await call(ownerId, 'finish', id).catch(() => {});
  };

  const sent = run().then(
    () => {
      sending.delete(id);
      discardOutboxFiles(id);
    },
    (e: unknown) => {
      sending.delete(id);
      markNotStarted(e);
      if (!jobs.find((j) => j.id === id)?.handed) forgetVideoJob(id);
      throw e;
    },
  );
  sent.catch(() => {});
  started.catch(() => {});

  const s: Sending = {
    id,
    started,
    sent,
    cancel: () => {
      cancelled = true;
      stop?.();
      sending.delete(id);
      forgetVideoJob(id);
    },
  };
  sending.set(id, s);
  return s;
}

/** Wait for the server to finish with it (while the app's open). */
export async function waitForVideo(id: string, isCancelled: () => boolean): Promise<PipelineResult> {
  let misses = 0;
  for (let i = 0; ; i++) {
    if (isCancelled()) throw new UploadFailed('Cancelled.');
    try {
      const row = await readJob(id);
      misses = 0;
      if (row?.status === 'ready' && row.result) return row.result;
      if (row?.status === 'rejected') throw new UploadRejected('content_policy');
      if (row?.status === 'failed') throw new UploadFailed('We couldn’t prepare this video. Try another one.', false);
    } catch (e) {
      if (e instanceof UploadRejected || (e instanceof UploadFailed && !e.retryable)) throw e;
      if (++misses > 10) throw e;
    }
    await new Promise((r) => setTimeout(r, i < 20 ? 2_500 : 6_000));
  }
}

/** Post it by itself once it's ready. */
export async function publishWhenReady(id: string, payload: Record<string, unknown>): Promise<string> {
  const { data, error } = await supabase.rpc('publish_video_job', { _id: id, _payload: payload });
  if (error) throw error;
  put(id, { handed: true });
  watch();
  return String(data);
}

/** Don't post it after all. */
export async function cancelVideo(id: string): Promise<void> {
  sending.get(id)?.cancel();
  forgetVideoJob(id);
  discardOutboxFiles(id);
  await supabase.rpc('cancel_video_job', { _id: id });
}

// ---------------------------------------------------------------------------
// After it's handed over: keep the banner truthful while the app's open.
// ---------------------------------------------------------------------------
let timer: ReturnType<typeof setTimeout> | null = null;
const OUTCOME_MS = 6_000;

function watch(): void {
  if (timer || Platform.OS === 'web') return;
  const tick = async () => {
    timer = null;
    const open = jobs.filter((j) => j.handed && j.stage === 'processing' && !j.outcome);
    if (open.length === 0) {
      if (jobs.some((j) => j.handed && !j.outcome)) timer = setTimeout(tick, 5_000);
      return;
    }
    if (AppState.currentState === 'active' && !isSimulatingOffline()) {
      try {
        const ids = open.map((j) => j.id);
        const [{ data: rows }, { data: posts }] = await Promise.all([
          supabase.from('video_jobs').select('id, status, handled').in('id', ids),
          supabase.from('posts').select('id, moderation_status').in('id', ids),
        ]);
        for (const r of (rows ?? []) as { id: string; status: string; handled: boolean }[]) {
          if (!r.handled) continue;
          const post = ((posts ?? []) as { id: string; moderation_status: string }[]).find((p) => p.id === r.id);
          settle(r.id, post ? (post.moderation_status === 'approved' ? 'live' : 'held')
            : r.status === 'rejected' ? 'rejected' : 'failed');
        }
      } catch {
        // asked again shortly
      }
    }
    timer = setTimeout(tick, 5_000);
  };
  timer = setTimeout(tick, 3_000);
}

function settle(id: string, outcome: VideoOutcome): void {
  put(id, { outcome });
  setTimeout(() => forgetVideoJob(id), OUTCOME_MS);
}

/** Opening the app (or an account): anything still being prepared shows again. */
export async function resumeVideoJobs(ownerId: string): Promise<void> {
  if (Platform.OS === 'web') return;
  const { data } = await supabase
    .from('video_jobs')
    .select('id')
    .eq('status', 'processing')
    .eq('handled', false)
    .not('publish', 'is', null);
  for (const r of (data ?? []) as { id: string }[]) put(r.id, { ownerId, stage: 'processing', progress: 1, handed: true });
  if (data?.length) watch();
}
