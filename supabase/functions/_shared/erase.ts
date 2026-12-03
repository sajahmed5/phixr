// Full account erasure, shared by delete-account (the person or staff) and
// parent-approval (a parent deleting their child's account).
//
// Deleting `auth.users` cascades every DB row, but storage objects are NOT cascaded, so
// every object the user owns (keys are `{uid}/...`) is removed first, then the auth user.
// The `evidence` bucket is deliberately NOT touched: CSAM evidence copies are held under
// legal retention and are not user-erasable.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4';

import { r2DeleteFolder } from './r2.ts';

// Every bucket a user owns objects in, EXCEPT `evidence` (legal retention).
export const USER_BUCKETS = ['media', 'media-staging', 'avatars', 'exports', 'proof', 'feedback'];

/** Remove every object under the `{uid}/` prefix in one bucket. Returns the count removed. */
export async function purgeBucket(svc: SupabaseClient, bucket: string, uid: string): Promise<number> {
  let removed = 0;
  // Keys are flat under the uid prefix ({uid}/{id}.ext). Each page is removed before the
  // next is read, so the next one always starts at the beginning again.
  for (let page = 0; page < 200; page += 1) {
    const { data, error } = await svc.storage.from(bucket).list(uid, { limit: 1000 });
    if (error) throw new Error(`list ${bucket}: ${error.message}`);
    if (!data || data.length === 0) break;
    const paths = data.map((f) => `${uid}/${f.name}`);
    const { error: rmErr } = await svc.storage.from(bucket).remove(paths);
    if (rmErr) throw new Error(`remove ${bucket}: ${rmErr.message}`);
    removed += paths.length;
    if (data.length < 1000) break;
  }
  return removed;
}

/** Storage first (keys still enumerable), then the auth user (cascades the rows). */
export async function eraseUser(svc: SupabaseClient, uid: string): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {};
  for (const bucket of USER_BUCKETS) {
    deleted[bucket] = await purgeBucket(svc, bucket, uid);
  }
  // The Cloudflare R2 copy of their media (same {uid}/ keys).
  deleted['r2'] = await r2DeleteFolder(svc, uid);
  const { error } = await svc.auth.admin.deleteUser(uid);
  if (error) throw new Error(`delete user: ${error.message}`);
  return deleted;
}
