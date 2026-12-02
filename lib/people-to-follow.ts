import { signMediaPaths } from '@/lib/media';
import { followUser } from '@/lib/profile';
import { supabase } from '@/lib/supabase';
import type { SuggestedAccount } from '@/types';

export { appendPage, countFollowed } from '@/lib/people-to-follow-helpers';

export const PEOPLE_PAGE = 10;
const THUMBS_PER_ACCOUNT = 3;

/** The next people to suggest, skipping everyone already shown (20261202080000). */
export async function fetchPeopleToFollow(
  exclude: string[],
  limit = PEOPLE_PAGE,
): Promise<SuggestedAccount[]> {
  const { data, error } = await supabase.rpc('people_to_follow', { _limit: limit, _exclude: exclude });
  if (error) throw error;
  return (data ?? []) as SuggestedAccount[];
}

/** Up to three recent public post thumbnails for each person, ready to show. */
export async function fetchThumbnails(ids: string[]): Promise<Record<string, string[]>> {
  if (ids.length === 0) return {};
  // Capped: popular accounts would otherwise pull their whole post history.
  const { data } = await supabase
    .from('posts')
    .select('user_id, thumbnail_url, created_at')
    .in('user_id', ids)
    .eq('visibility', 'public')
    .eq('moderation_status', 'approved')
    .order('created_at', { ascending: false })
    .limit(ids.length * THUMBS_PER_ACCOUNT * 4);
  const rows = (data ?? []) as { user_id: string; thumbnail_url: string }[];
  // thumbnail_url is a key in the private media bucket: it has to be signed to show.
  const signed = await signMediaPaths(rows.map((p) => p.thumbnail_url));
  const byUser: Record<string, string[]> = {};
  for (const p of rows) {
    const list = (byUser[p.user_id] ??= []);
    if (list.length < THUMBS_PER_ACCOUNT) list.push(signed.get(p.thumbnail_url) ?? p.thumbnail_url);
  }
  return byUser;
}

/** Where I stand with each of these people right now (a follow made on their profile counts). */
export async function myFollowStatuses(
  me: string,
  ids: string[],
): Promise<Record<string, SuggestedAccount['follow_status']>> {
  if (ids.length === 0) return {};
  const { data, error } = await supabase
    .from('follows')
    .select('followee_id, status')
    .eq('follower_id', me)
    .in('followee_id', ids);
  if (error) throw error;
  const out: Record<string, SuggestedAccount['follow_status']> = {};
  for (const id of ids) out[id] = null;
  for (const r of (data ?? []) as { followee_id: string; status: 'pending' | 'accepted' }[]) {
    out[r.followee_id] = r.status;
  }
  return out;
}

/** Follow, or undo a follow. Returns the new status. */
export async function setFollow(
  me: string,
  account: Pick<SuggestedAccount, 'id' | 'follow_status'>,
): Promise<SuggestedAccount['follow_status']> {
  if (account.follow_status !== null) {
    const { error } = await supabase.from('follows').delete().eq('follower_id', me).eq('followee_id', account.id);
    if (error) throw error;
    return null;
  }
  return followUser(account); // the server decides whether it waits for approval
}
