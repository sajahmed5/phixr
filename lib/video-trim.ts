import { requireOptionalNativeModule } from 'expo';

import { supabase } from '@/lib/supabase';

/** The part of a video that was chosen. Nothing is cut until it's sent. */
export type Trim = { startMs: number; endMs: number };

/** Everyone can post a minute; the server says who can post more (my_video_limit). */
export const BASE_VIDEO_SECONDS = 60;
export const STORY_SECONDS = 30;
/** Longer than this and Home shows the first minute (a hair over, for rounding). */
export const LONG_VIDEO_SECONDS = 61;

const native = requireOptionalNativeModule<{
  trim(source: string, startMs: number, endMs: number): Promise<string>;
}>('PhixrVideo');

export const canTrim = native != null;

/** A copy with only the chosen part. */
export async function trimVideo(uri: string, trim: Trim): Promise<string> {
  if (!native) throw new Error('Trimming isn’t available on this version.');
  return native.trim(uri, Math.max(0, Math.round(trim.startMs)), Math.round(trim.endMs));
}

let known: { userId: string; seconds: number; at: number } | null = null;

/** How long a video this account can post. A minute if we can't ask. */
export async function videoLimitSeconds(userId: string | undefined): Promise<number> {
  if (!userId || !canTrim) return BASE_VIDEO_SECONDS;
  if (known?.userId === userId && Date.now() - known.at < 10 * 60_000) return known.seconds;
  const { data, error } = await supabase.rpc('my_video_limit');
  const seconds = Number(data);
  if (error || !(seconds >= BASE_VIDEO_SECONDS)) {
    return known?.userId === userId ? known.seconds : BASE_VIDEO_SECONDS;
  }
  known = { userId, seconds, at: Date.now() };
  return seconds;
}

/** "60 seconds", "3 minutes". */
export function limitText(seconds: number): string {
  return seconds > 60 && seconds % 60 === 0 ? `${seconds / 60} minutes` : `${seconds} seconds`;
}

/** 2:41 */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Route params and back. */
export const trimParams = (t: Trim | undefined) =>
  t ? { from: String(Math.round(t.startMs)), to: String(Math.round(t.endMs)) } : {};
export function trimFromParams(from?: string, to?: string): Trim | undefined {
  const startMs = Number(from);
  const endMs = Number(to);
  return from != null && to != null && endMs > startMs && startMs >= 0 ? { startMs, endMs } : undefined;
}
