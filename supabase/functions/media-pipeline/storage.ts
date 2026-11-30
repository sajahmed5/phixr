// ============================================================================
// storage.ts — Supabase clients + bucket helpers.
//   * service client: privileged storage writes (bypasses RLS) for the pipeline.
//   * user client: bound to the caller's JWT, used ONLY to authenticate the
//     caller and to claim a rate-limit slot under their identity.
//
// STAGING_BUCKET is private; SERVING_BUCKET is private + RLS. Cleanup helpers
// make failures leave nothing orphaned.
// ============================================================================
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4';

export const STAGING_BUCKET = 'media-staging';
export const SERVING_BUCKET = 'media';
/** Public: profile photos and covers. Written by profile-photo.ts only. */
export const AVATARS_BUCKET = 'avatars';

export function serviceClient(): SupabaseClient {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } },
  );
}

export function userClient(jwt: string): SupabaseClient {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${jwt}` } } },
  );
}

export async function putObject(
  svc: SupabaseClient, bucket: string, path: string, bytes: Uint8Array, contentType: string,
): Promise<void> {
  // Serving keys are unique per upload and never rewritten in place, so they can be
  // cached for a year (the default is 1 hour). Staging objects are transient — leave them.
  const cacheControl = bucket === SERVING_BUCKET || bucket === AVATARS_BUCKET ? '31536000' : undefined;
  const { error } = await svc.storage.from(bucket).upload(path, bytes, { contentType, upsert: true, cacheControl });
  if (error) throw new Error(`storage upload ${bucket}/${path}: ${error.message}`);
}

export async function downloadObject(svc: SupabaseClient, bucket: string, path: string): Promise<Uint8Array> {
  const { data, error } = await svc.storage.from(bucket).download(path);
  if (error || !data) throw new Error(`storage download ${bucket}/${path}: ${error?.message}`);
  return new Uint8Array(await data.arrayBuffer());
}

/** Best-effort removal — used for cleanup on failure; never throws. */
export async function removeObjects(svc: SupabaseClient, bucket: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  try {
    await svc.storage.from(bucket).remove(paths);
  } catch (e) {
    console.error(`[cleanup] failed to remove ${bucket}/${paths.join(',')}:`, e);
  }
}

/**
 * Record the moderation verdict for a stored media key so the BEFORE-INSERT trigger on
 * posts can stamp it onto the post the client later creates (the client cannot set
 * moderation_status itself). Keyed by the media object key + owner.
 */
export async function recordVerdict(
  svc: SupabaseClient, mediaKey: string, ownerId: string, moderationStatus: string, durationSeconds?: number,
): Promise<void> {
  const { error } = await svc.from('pipeline_verdicts').upsert({
    media_key: mediaKey,
    owner_id: ownerId,
    moderation_status: moderationStatus,
    ...(durationSeconds ? { duration_seconds: durationSeconds } : {}),
  });
  if (error) throw new Error(`record verdict: ${error.message}`);
}

/** Short-lived signed URL for immediate client preview (bucket is private). */
export async function signedUrl(svc: SupabaseClient, bucket: string, path: string, expiresIn = 3600): Promise<string | null> {
  const { data, error } = await svc.storage.from(bucket).createSignedUrl(path, expiresIn);
  return error ? null : (data?.signedUrl ?? null);
}
