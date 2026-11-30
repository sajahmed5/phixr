// ============================================================================
// profile-photo.ts — profile photos and covers (the public `avatars` bucket).
//
// Same checks as a post's photo: type by content, size, strip + verify, adult scan, CSAM
// step. Two differences:
//   * nothing is written until every check has passed, because the bucket is public;
//   * borderline photos are refused, not held: there is no review queue for these (Saj,
//     2026-11-30). A check that couldn't run refuses too, and says to try again.
// ============================================================================
import { config } from './config.ts';
import { detectMedia } from './content-type.ts';
import { stubScanner } from './csam.ts';
import { readDimensions } from './dimensions.ts';
import { readPixelDimensions } from './exif.ts';
import { processImage, verifyStripped } from './image.ts';
import type { PipelineResult } from './process.ts';
import { AVATARS_BUCKET, putObject } from './storage.ts';
import { scanAndLabel } from './vision.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4';

import { reportError } from '../_shared/sentry.ts';

export type ProfilePhotoKind = 'avatar' | 'cover';
export const isProfilePhotoKind = (v: unknown): v is ProfilePhotoKind => v === 'avatar' || v === 'cover';

// 320px covers the largest avatar (84pt at @3x); a cover is as wide as the biggest phone.
const SIZES = { avatar: 320, cover: 2000 } as const;

function json(body: Record<string, unknown>, status = 200): PipelineResult {
  return { status, body };
}

/** Steps that can be swapped out when testing without the network. */
type Steps = { scan: typeof scanAndLabel; put: typeof putObject };

export async function processProfilePhoto(
  svc: SupabaseClient,
  owner: string,
  kind: ProfilePhotoKind,
  bytes: Uint8Array,
  steps: Steps = { scan: scanAndLabel, put: putObject },
): Promise<PipelineResult> {
  try {
    const detected = detectMedia(bytes);
    if (!detected.ok || detected.kind !== 'image') {
      return json({ error: 'unsupported_type', message: 'Choose a photo.' }, 415);
    }
    if (bytes.length > config.limits.maxImageBytes) {
      return json({
        error: 'too_large',
        message: `Max ${Math.round(config.limits.maxImageBytes / 1048576)} MB for image.`,
      }, 413);
    }
    const dims = readDimensions(bytes, detected.mime) ?? await readPixelDimensions(bytes);
    if (dims && (dims.width * dims.height) / 1e6 > config.limits.maxImageMegapixels) {
      return json({ error: 'image_too_large', message: 'That photo is too large. Try a smaller one.' }, 413);
    }

    // JPEG: a cover's file name has to end .jpg (profiles_cover_url_own_folder).
    const image = await processImage(bytes, detected.mime, {
      format: 'jpeg',
      displayMaxEdge: kind === 'cover' ? SIZES.cover : undefined,
      thumbnailMaxEdge: SIZES.avatar,
    });
    const stored = kind === 'cover' ? image.display : image.thumbnail;
    await verifyStripped(image.display);
    await verifyStripped(stored);

    // An avatar is small enough to make the scan less sure, so the bigger copy is checked too.
    const checked = kind === 'cover' ? [stored] : [image.display, stored];
    const results = await Promise.all(checked.map((b) => steps.scan(b, { landmarks: false })));
    const known = results.filter((r) => r.scores);
    if (known.some((r) => r.decision !== 'approve')) return json({ error: 'rejected', reason: 'content_policy' }, 422);
    if (known.length < results.length) {
      return json({
        error: 'check_unavailable',
        message: 'We couldn’t check that photo just now. Try again in a little while.',
      }, 503);
    }
    for (const b of checked) {
      const csam = await stubScanner.scan(b, { userId: owner, mime: image.mime });
      if (csam.status === 'reject') {
        return json({ error: 'rejected', reason: 'content_policy', case_ref: csam.caseRef }, 422);
      }
    }

    const path = `${owner}/${kind}_${Date.now()}.jpg`;
    await steps.put(svc, AVATARS_BUCKET, path, stored, image.mime);
    return json({ path });
  } catch (e) {
    console.error('[media-pipeline] profile photo failed:', e);
    await reportError(e, { stage: 'profile-photo' });
    return json({ error: 'processing_failed', message: 'Couldn’t save that photo. Try again.' }, 500);
  }
}
