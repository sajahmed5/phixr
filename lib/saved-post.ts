import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';

import { currentUri, discardOutboxFiles, keepForOutbox, outboxFileExists } from '@/lib/offline-files';
import type { PickedMedia } from '@/lib/upload';
import type { Composition, Draft } from '@/lib/upload-manager';
import type { VideoOverlay } from '@/lib/video-overlays';

/**
 * "Save for later" for personal accounts (drafts are a business tool): ONE unfinished
 * post kept on the phone, per account. The camera offers it back as "Continue your
 * post". Nothing is uploaded until the user presses Post — continuing runs the media
 * through the upload pipeline again (same safety scans) from the kept copies.
 *
 * The media is copied into the app's document folder (the camera/picker files live in
 * temporary storage the OS may clear), next to the offline outbox's copies.
 */

export type SavedPost = {
  /** The composition it was saved from, so re-saves of the same post skip re-copying. */
  compId: string;
  /** Folder holding the kept media copies (under the outbox root). */
  folder: string;
  savedAt: string;
  media: PickedMedia[];
  draft: Draft;
  overlays: VideoOverlay[];
};

const keyFor = (userId: string) => `saved-post:${userId}`;

// Saves and discards run one at a time, so an autosave can't land after a discard.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
}

async function read(userId: string): Promise<SavedPost | null> {
  try {
    const raw = await AsyncStorage.getItem(keyFor(userId));
    if (!raw) return null;
    const saved = JSON.parse(raw) as SavedPost;
    return { ...saved, media: saved.media.map((m) => ({ ...m, uri: currentUri(m.uri) })) };
  } catch {
    return null;
  }
}

/** The kept post, or null. A post whose media files have gone is dropped. */
export function getSavedPost(userId: string): Promise<SavedPost | null> {
  return serial(async () => {
    const saved = await read(userId);
    if (!saved) return null;
    if (saved.media.length === 0 || !saved.media.every((m) => outboxFileExists(m.uri))) {
      await AsyncStorage.removeItem(keyFor(userId)).catch(() => {});
      discardOutboxFiles(saved.folder);
      return null;
    }
    return saved;
  });
}

/**
 * Keep this composition on the phone. `replace: false` (autosave) only writes when the
 * slot is empty or already holds this same post, so a quietly autosaved new post never
 * overwrites one the user chose to save. "Save for later" passes `replace: true`.
 * Resolves true when it was saved.
 */
export function keepPostOnPhone(
  userId: string,
  comp: Pick<Composition, 'id' | 'media' | 'extras' | 'draft' | 'overlays'>,
  opts: { replace: boolean },
): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(false);
  return serial(async () => {
    const existing = await read(userId);
    const same = existing?.compId === comp.id;
    if (existing && !same && !opts.replace) return false;

    let folder: string;
    let media: PickedMedia[];
    if (same && existing) {
      // Same post: its media is already kept (and may BE the kept copies, when the
      // post was continued from the slot) — only the caption/tags/etc. change.
      folder = existing.folder;
      media = existing.media;
    } else {
      folder = `saved-${Crypto.randomUUID()}`;
      media = [comp.media, ...comp.extras].map((m, i) => ({
        ...m,
        uri: keepForOutbox(folder, i, m.uri, m.type),
      }));
    }
    const saved: SavedPost = {
      compId: comp.id,
      folder,
      savedAt: new Date().toISOString(),
      media,
      draft: comp.draft,
      overlays: comp.overlays,
    };
    await AsyncStorage.setItem(keyFor(userId), JSON.stringify(saved));
    if (existing && !same) discardOutboxFiles(existing.folder);
    return true;
  });
}

/**
 * Forget the kept post. With `compId`, only if the slot holds that post (posting or
 * discarding one composition must never delete a different saved post).
 */
export function discardSavedPost(userId: string, compId?: string): Promise<void> {
  return serial(async () => {
    const existing = await read(userId);
    if (!existing || (compId && existing.compId !== compId)) return;
    await AsyncStorage.removeItem(keyFor(userId)).catch(() => {});
    discardOutboxFiles(existing.folder);
  });
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function savedAgo(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}
