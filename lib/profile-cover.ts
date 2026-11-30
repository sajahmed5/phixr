import { File, Paths } from 'expo-file-system';
import * as ImageManipulator from 'expo-image-manipulator';

import { signMediaPaths } from '@/lib/media';
import { supabase } from '@/lib/supabase';

/**
 * Profile cover (report #106). A cover is a photo in the public avatars bucket
 * (<uid>/cover_<ts>.jpg — the database only accepts the owner's own folder), or a
 * plain colour, or nothing (Phixr orange). `position` is the vertical framing:
 * 0 shows the top of the photo, 100 the bottom.
 */
/** First one is Phixr orange (BRAND.accent), the default when no cover is set. */
export const COVER_COLORS = ['#FF7A18', '#D4537E', '#7F77DD', '#378ADD', '#1D9E75', '#2C2C2A'] as const;

/** Wide enough for the biggest phones at @3x without being heavy. */
const COVER_WIDTH = 1500;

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

/** Resize a local image and make it the cover. */
export async function setCoverPhoto(localUri: string, position: number, oldUrl?: string | null): Promise<string> {
  const id = await myId();
  const ctx = ImageManipulator.ImageManipulator.manipulate(localUri);
  ctx.resize({ width: COVER_WIDTH });
  const ref = await ctx.renderAsync();
  const out = await ref.saveAsync({ compress: 0.8, format: ImageManipulator.SaveFormat.JPEG });
  const bytes = await (await fetch(out.uri)).arrayBuffer();
  const path = `${id}/cover_${Date.now()}.jpg`;
  // Unique name per upload, so it can be cached for a year (same as avatars).
  const { error } = await supabase.storage
    .from('avatars')
    .upload(path, bytes, { contentType: 'image/jpeg', upsert: false, cacheControl: '31536000' });
  if (error) throw error;
  const url = supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl;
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
