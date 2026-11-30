import { File, Paths } from 'expo-file-system';

import { signMediaPaths } from '@/lib/media';
import { uploadProfilePhoto } from '@/lib/profile-photo';
import { supabase } from '@/lib/supabase';

/**
 * Profile cover (report #106). A cover is a photo in the public avatars bucket
 * (<uid>/cover_<ts>.jpg — saved by the server once it passes the safety check), or a
 * plain colour, or nothing (Phixr orange). `position` is the vertical framing:
 * 0 shows the top of the photo, 100 the bottom.
 */
/** First one is Phixr orange (BRAND.accent), the default when no cover is set. */
export const COVER_COLORS = ['#FF7A18', '#D4537E', '#7F77DD', '#378ADD', '#1D9E75', '#2C2C2A'] as const;

async function myId(): Promise<string> {
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new Error('Not signed in');
  return data.user.id;
}

async function update(patch: { cover_url?: string | null; cover_color?: string | null; cover_position?: number }) {
  const id = await myId();
  const { error } = await supabase.from('profiles').update(patch).eq('id', id);
  if (error) throw error;
}

/** Remove an old cover file (best effort — a leftover file is harmless). */
async function removeOld(oldUrl: string | null | undefined) {
  const m = oldUrl?.match(/\/object\/public\/avatars\/(.+)$/);
  if (m) await supabase.storage.from('avatars').remove([decodeURIComponent(m[1])]).then(() => undefined, () => undefined);
}

/** Check a local image and make it the cover. */
export async function setCoverPhoto(localUri: string, position: number, oldUrl?: string | null): Promise<string> {
  const url = await uploadProfilePhoto('cover', localUri);
  await update({ cover_url: url, cover_color: null, cover_position: Math.round(position) });
  void removeOld(oldUrl);
  return url;
}

/** Download one of your own posts' full-size image to a local file for framing. */
export async function downloadPostImage(postId: string): Promise<string> {
  const { data, error } = await supabase.from('posts').select('media_url, media_type').eq('id', postId).single();
  if (error) throw error;
  const row = data as { media_url: string; media_type: string };
  if (row.media_type !== 'image') throw new Error('Only photos can be a cover');
  const signed = (await signMediaPaths([row.media_url])).get(row.media_url) ?? row.media_url;
  const file = new File(Paths.cache, `cover-src-${postId}-${Date.now()}.jpg`);
  await File.downloadFileAsync(signed, file);
  return file.uri;
}

export async function setCoverColor(color: string, oldUrl?: string | null): Promise<void> {
  await update({ cover_url: null, cover_color: color, cover_position: 50 });
  void removeOld(oldUrl);
}

export async function setCoverPosition(position: number): Promise<void> {
  await update({ cover_position: Math.round(position) });
}

export async function removeCover(oldUrl?: string | null): Promise<void> {
  await update({ cover_url: null, cover_color: null, cover_position: 50 });
  void removeOld(oldUrl);
}
