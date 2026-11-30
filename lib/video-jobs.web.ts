import type { PipelineResult } from '@/lib/upload';
import { UploadFailed } from '@/lib/upload-errors';
import type { Sending, VideoJob } from '@/lib/video-job-types';

export type { Sending, VideoJob, VideoOutcome, VideoStage } from '@/lib/video-job-types';

// The browser uploads through the media pipeline, as before. See video-jobs.ts.

const NONE: VideoJob[] = [];
export const getVideoJobs = (): VideoJob[] => NONE;
export const subscribeVideoJobs = (): (() => void) => () => {};
export const forgetVideoJob = (): void => {};
export async function resumeVideoJobs(): Promise<void> {}
export async function cancelVideo(): Promise<void> {}
export function sendVideo(): Sending {
  throw new UploadFailed('Not available here.', false);
}
export async function waitForVideo(): Promise<PipelineResult> {
  throw new UploadFailed('Not available here.', false);
}
export async function publishWhenReady(): Promise<string> {
  throw new UploadFailed('Not available here.', false);
}
