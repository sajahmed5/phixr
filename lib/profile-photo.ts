import * as ImageManipulator from 'expo-image-manipulator';

import { supabase } from '@/lib/supabase';
import { UploadFailed, UploadRejected, uploadToPipeline } from '@/lib/upload';

/** The message is for the person: show it as it is. */
export class ProfilePhotoError extends Error {}

/**
 * Widest side-to-side the server is sent. It keeps avatars at 320px (the largest use is the
 * 84pt profile header at @3x), but checks them at this size, where the check is surer.
 */
const WIDTH = { avatar: 1024, cover: 1500 } as const;
/** A little under the server's 4 MP: a very tall photo reaches it first. */
const MAX_PIXELS = 3_950_000;

/**
 * Send a profile photo or cover through the safety check. Only the server can save to the
 * public avatars bucket. Returns the photo's public address, to put on the profile.
 */
export async function uploadProfilePhoto(kind: 'avatar' | 'cover', localUri: string): Promise<string> {
  let path: string | undefined;
  try {
    const photo = await ImageManipulator.ImageManipulator.manipulate(localUri).renderAsync();
    const scale = Math.min(1, WIDTH[kind] / photo.width, Math.sqrt(MAX_PIXELS / (photo.width * photo.height)));
    const ctx = ImageManipulator.ImageManipulator.manipulate(localUri);
    if (scale < 1) ctx.resize({ width: Math.floor(photo.width * scale) });
    const out = await (await ctx.renderAsync()).saveAsync({
      compress: 0.9,
      format: ImageManipulator.SaveFormat.JPEG,
    });
    const result = await uploadToPipeline(
      {
        uri: out.uri,
        type: 'image',
        mime: 'image/jpeg',
        fileName: 'upload.jpg',
        width: out.width,
        height: out.height,
        purpose: kind,
      },
      () => {},
    );
    path = (result as { path?: string }).path;
  } catch (e) {
    if (e instanceof UploadRejected) {
      throw new ProfilePhotoError('That photo didn’t pass our safety check. Choose another photo.');
    }
    if (e instanceof UploadFailed) throw new ProfilePhotoError(e.message);
    throw e;
  }
  if (!path) throw new ProfilePhotoError('Couldn’t save that photo. Try again.');
  return supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl;
}

/** Take a replaced photo or cover off the server (best effort: your own files only). */
export async function removeOldPhoto(oldUrl: string | null | undefined): Promise<void> {
  const m = oldUrl?.match(/\/object\/public\/avatars\/([^?]+)/);
  if (m) await supabase.storage.from('avatars').remove([decodeURIComponent(m[1])]).then(() => undefined, () => undefined);
}
