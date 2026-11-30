import { useMemo, useSyncExternalStore } from 'react';

import { useAuth } from '@/lib/auth-context';
import { getVideoJobs, subscribeVideoJobs, type VideoJob } from '@/lib/video-jobs';

/** This account's videos on their way up or being prepared. */
export function useVideoJobs(): VideoJob[] {
  const { user } = useAuth();
  const all = useSyncExternalStore(subscribeVideoJobs, getVideoJobs, getVideoJobs);
  return useMemo(() => all.filter((j) => j.ownerId === user?.id), [all, user?.id]);
}

export function useVideoJob(id: string | undefined): VideoJob | undefined {
  return useVideoJobs().find((j) => j.id === id);
}

const MB = 1048576;

/** What to say while it's on its way. */
export function videoJobText(j: VideoJob): { title: string; detail: string; fraction: number | null } {
  if (j.stage === 'preparing') {
    return { title: 'Preparing your video', detail: 'Keep Phixr open for a moment.', fraction: j.progress };
  }
  if (j.stage === 'uploading') {
    const size = j.totalBytes ? `${Math.round(j.sentBytes / MB)} of ${Math.max(1, Math.round(j.totalBytes / MB))} MB. ` : '';
    return { title: 'Uploading your video', detail: `${size}You can leave the app.`, fraction: j.progress };
  }
  return { title: 'Getting it ready', detail: 'We’ll tell you when it’s live.', fraction: null };
}
