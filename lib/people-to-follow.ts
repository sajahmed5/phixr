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
  const withLikes = await fetchThumbnailsWithLikes(ids);
  const out: Record<string, string[]> = {};
  for (const [id, list] of Object.entries(withLikes)) out[id] = list.map((t) => t.uri);
  return out;
}

/** A picture under "Find people to follow", with its like count (null: the poster hides it). */
export type ThumbWithLikes = { uri: string; likes: number | null };

/**
 * The same thumbnails, each with its like count (Saj, 3 December). Someone who chose "Hide
 * my like counts" gets no number, as everywhere else (likes_hidden_for on the server).
 */
export async function fetchThumbnailsWithLikes(ids: string[]): Promise<Record<string, ThumbWithLikes[]>> {
  if (ids.length === 0) return {};
  // Capped: popular accounts would otherwise pull their whole post history.
  const { data } = await supabase
    .from('posts')
    .select('user_id, thumbnail_url, like_count, created_at')
    .in('user_id', ids)
    .eq('visibility', 'public')
    .eq('moderation_status', 'approved')
    .order('created_at', { ascending: false })
    .limit(ids.length * THUMBS_PER_ACCOUNT * 4);
  const rows = (data ?? []) as { user_id: string; thumbnail_url: string; like_count: number | null }[];
  // thumbnail_url is a key in the private media bucket: it has to be signed to show.
  const [signed, hidden] = await Promise.all([
    signMediaPaths(rows.map((p) => p.thumbnail_url)),
    likesHiddenFor(ids),
  ]);
  const byUser: Record<string, ThumbWithLikes[]> = {};
  for (const p of rows) {
    const list = (byUser[p.user_id] ??= []);
    if (list.length < THUMBS_PER_ACCOUNT) {
      list.push({
        uri: signed.get(p.thumbnail_url) ?? p.thumbnail_url,
        likes: hidden.has(p.user_id) ? null : (p.like_count ?? 0),
      });
    }
  }
  return byUser;
}

/** Of these people, the ones who hide their like counts. On failure: all of them, to be safe. */
async function likesHiddenFor(ids: string[]): Promise<Set<string>> {
  const { data, error } = await supabase.rpc('likes_hidden_for', { _users: ids });
  if (error) return new Set(ids);
  return new Set(((data ?? []) as (string | { likes_hidden_for: string })[]).map((r) =>
    typeof r === 'string' ? r : r.likes_hidden_for,
  ));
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
