import { removeAccount } from '@/lib/accounts';
import { signMediaPaths } from '@/lib/media';
import { supabase } from '@/lib/supabase';

export type ProfileOverview = {
  id: string;
  handle: string;
  display_name: string;
  bio: string | null;
  avatar_url: string | null;
  is_private: boolean;
  follower_count: number;
  following_count: number;
  post_count: number;
  is_self: boolean;
  follow_status: 'pending' | 'accepted' | null;
  is_blocked: boolean;
  is_muting: boolean;
  locked: boolean;
  /** #106: cover photo (public avatars bucket) or colour; framing 0 (top) – 100 (bottom). */
  cover_url?: string | null;
  cover_color?: string | null;
  cover_position?: number | null;
  verified?: boolean;
  /** An adult looking at an under-18 who hasn't accepted them: name and photo only, and no
   *  Follow button (counts and bio come back empty). */
  shielded?: boolean;
  /** An under-18 looking at an adult who doesn't follow them: offer "Invite to follow you". */
  can_invite?: boolean;
  invite_pending?: boolean;
  /** False when a share link to this profile wouldn't open (e.g. a UK teen). */
  can_share?: boolean;
};

export type GridPost = {
  id: string;
  thumbnail_url: string; // signed
  media_type: 'image' | 'video';
  visibility: 'public' | 'private';
  moderation_status: 'approved' | 'flagged' | 'pending' | 'removed';
  /** Total media items (1 = single, >1 = carousel), for the grid's stacked badge. */
  media_count?: number;
  /** Part 12C: pinned posts lead the grid. */
  pinned_at?: string | null;
  /** Your own grid only (report 141): totals, never who. */
  like_count?: number;
  comment_count?: number;
  skip_count?: number;
};

export async function getProfileOverview(handle: string): Promise<ProfileOverview | null> {
  const { data, error } = await supabase.rpc('get_profile_overview', { _handle: handle });
  if (error) throw error;
  return (data?.[0] as ProfileOverview) ?? null;
}

/**
 * Posts for the grid. Queried directly so the posts RLS applies — a private post
 * is returned only to the owner and accepted followers (see the runtime check in
 * verify_profile.js). Thumbnails are signed for the private `media` bucket.
 */
export async function getProfilePosts(
  userId: string,
  opts: { withCounts?: boolean } = {},
): Promise<GridPost[]> {
  // Report 141: on your own profile each tile shows its likes, comments and skips.
  const cols =
    'id, thumbnail_url, media_type, visibility, moderation_status, pinned_at, created_at' +
    (opts.withCounts ? ', like_count, comment_count, skip_count' : '');
  // Part 12C/12D: pinned posts first, and accepted collab posts appear on the
  // co-author's grid too (posts RLS still applies to every row fetched).
  const { collabPostIds } = await import('@/lib/showcase');
  const collabIds = await collabPostIds(userId).catch(() => [] as string[]);
  const own = supabase
    .from('posts')
    .select(cols)
    .eq('user_id', userId)
    .neq('moderation_status', 'removed');
  const collab = collabIds.length
    ? supabase
        .from('posts')
        .select(cols)
        .in('id', collabIds)
        .neq('moderation_status', 'removed')
    : Promise.resolve({ data: [], error: null } as never);
  const [a, b] = await Promise.all([own, collab]);
  if (a.error) throw a.error;
  type Row = GridPost & { pinned_at: string | null; created_at: string };
  const seen = new Set<string>();
  const rows = ([...(a.data ?? []), ...((b as unknown as { data: Row[] }).data ?? [])] as Row[])
    .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
    .sort((x, y) => {
      if (!!x.pinned_at !== !!y.pinned_at) return x.pinned_at ? -1 : 1;
      if (x.pinned_at && y.pinned_at) return x.pinned_at < y.pinned_at ? 1 : -1;
      return x.created_at < y.created_at ? 1 : -1;
    }) as GridPost[];
  const [signed, counts] = await Promise.all([
    signMediaPaths(rows.map((r) => r.thumbnail_url)),
    carouselCounts(rows.map((r) => r.id)),
  ]);
  return rows.map((r) => ({
    ...r,
    thumbnail_url: signed.get(r.thumbnail_url) ?? r.thumbnail_url,
    media_count: counts.get(r.id) ?? 1,
  }));
}

/**
 * Grid-order post ids only, for sibling navigation from the post viewer. The full
 * getProfilePosts signs every thumbnail and counts carousels — hundreds of rows plus a
 * signing round-trip, all discarded when the caller only steps between ids.
 */
export async function getProfilePostIds(userId: string): Promise<string[]> {
  const { collabPostIds } = await import('@/lib/showcase');
  const collabIds = await collabPostIds(userId).catch(() => [] as string[]);
  const sel = 'id, pinned_at, created_at';
  const own = supabase.from('posts').select(sel).eq('user_id', userId).neq('moderation_status', 'removed');
  const collab = collabIds.length
    ? supabase.from('posts').select(sel).in('id', collabIds).neq('moderation_status', 'removed')
    : Promise.resolve({ data: [], error: null } as never);
  const [a, b] = await Promise.all([own, collab]);
  if (a.error) throw a.error;
  type Row = { id: string; pinned_at: string | null; created_at: string };
  const seen = new Set<string>();
  return ([...(a.data ?? []), ...((b as unknown as { data: Row[] }).data ?? [])] as Row[])
    .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
    .sort((x, y) => {
      // Same order as getProfilePosts: pinned first, then newest.
      if (!!x.pinned_at !== !!y.pinned_at) return x.pinned_at ? -1 : 1;
      if (x.pinned_at && y.pinned_at) return x.pinned_at < y.pinned_at ? 1 : -1;
      return x.created_at < y.created_at ? 1 : -1;
    })
    .map((r) => r.id);
}

/**
 * Media count per post (1 = single, >1 = carousel) for the grid's stacked badge.
 * Never throws — a failure just means no badge.
 */
async function carouselCounts(ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const { data, error } = await supabase.from('post_media').select('post_id').in('post_id', ids);
  if (error || !data) return out;
  for (const row of data as { post_id: string }[]) {
    out.set(row.post_id, (out.get(row.post_id) ?? 1) + 1);
  }
  return out;
}

// ---- Relationships ---------------------------------------------------------

export async function followUser(target: { id: string }): Promise<'pending' | 'accepted'> {
  const { data: u } = await supabase.auth.getUser();
  const uid = u.user!.id;
  // Always request; a DB trigger upgrades it to 'accepted' only when the target is
  // public AND has follower-approval turned off. The client never decides this.
  const { data, error } = await supabase
    .from('follows')
    .insert({ follower_id: uid, followee_id: target.id, status: 'pending' })
    .select('status')
    .single();
  if (error && error.code !== '23505') {
    if (error.message?.includes('teen_follow')) throw new Error('Adults can’t follow this account. They can invite you to follow them instead.');
    throw error;
  }
  return ((data as { status?: string } | null)?.status as 'pending' | 'accepted') ?? 'pending';
}

/** An under-18 invites an adult to follow them (adults can't ask to follow under-18s). */
export async function inviteToFollow(userId: string): Promise<'sent' | 'following'> {
  const { data, error } = await supabase.rpc('invite_to_follow', { _user: userId });
  if (error) throw error;
  return data as 'sent' | 'following';
}

export async function cancelFollowInvite(userId: string): Promise<void> {
  const { error } = await supabase.rpc('cancel_follow_invite', { _user: userId });
  if (error) throw error;
}

/** The adult's answer to an under-18's invite. Accepting makes them a follower. */
export async function respondToFollowInvite(inviterId: string, accept: boolean): Promise<boolean> {
  const { data, error } = await supabase.rpc('respond_to_follow_invite', {
    _inviter: inviterId,
    _accept: accept,
  });
  if (error) throw error;
  return data === true;
}

/** Require new followers to be approved, even when the profile is public. */
export async function setFollowApproval(require: boolean): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('profiles')
    .update({ require_follow_approval: require })
    .eq('id', u.user!.id);
  if (error) throw error;
}

export async function unfollowUser(targetId: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('follows')
    .delete()
    .eq('follower_id', u.user!.id)
    .eq('followee_id', targetId);
  if (error) throw error;
}

export async function blockUser(targetId: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const uid = u.user!.id;
  // Blocking also drops any follow edges between the two.
  const { error } = await supabase.from('blocks').insert({ blocker_id: uid, blocked_id: targetId });
  if (error && error.code !== '23505') throw error;
  await supabase
    .from('follows')
    .delete()
    .or(
      `and(follower_id.eq.${uid},followee_id.eq.${targetId}),and(follower_id.eq.${targetId},followee_id.eq.${uid})`,
    );
}

/** Make someone stop following me (removes their follow edge). */
export async function removeFollower(followerId: string): Promise<void> {
  const { error } = await supabase.rpc('remove_follower', { _follower: followerId });
  if (error) throw error;
}

/**
 * 'private': makes all my public posts private. 'public': brings back only the ones that
 * did, never a post I made private myself. Returns how many changed.
 */
export async function setAllPostsVisibility(visibility: 'public' | 'private'): Promise<number> {
  const { data, error } = await supabase.rpc('set_all_my_posts_visibility', { _visibility: visibility });
  if (error) throw error;
  return (data as number) ?? 0;
}

/** How many posts 'public' would bring back. */
export async function countPostsMadePrivate(): Promise<number> {
  const { data, error } = await supabase.rpc('my_posts_made_private');
  if (error) throw error;
  return (data as number) ?? 0;
}

export async function unblockUser(targetId: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('blocks')
    .delete()
    .eq('blocker_id', u.user!.id)
    .eq('blocked_id', targetId);
  if (error) throw error;
}

export async function muteUser(targetId: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('mutes')
    .insert({ muter_id: u.user!.id, muted_id: targetId });
  if (error && error.code !== '23505') throw error;
}

export async function unmuteUser(targetId: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('mutes')
    .delete()
    .eq('muter_id', u.user!.id)
    .eq('muted_id', targetId);
  if (error) throw error;
}

export async function reportUser(targetId: string, reason: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase.from('reports').insert({
    reporter_id: u.user!.id,
    target_type: 'user',
    target_id: targetId,
    reason,
  });
  if (error) throw error;
}

// ---- Follow requests -------------------------------------------------------

export type FollowRequest = {
  follower_id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  created_at: string;
};

export async function getFollowRequests(): Promise<FollowRequest[]> {
  const { data: u } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('follows')
    .select(
      'follower_id, created_at, profiles!follows_follower_id_fkey(handle, display_name, avatar_url)',
    )
    .eq('followee_id', u.user!.id)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (
    (data ?? []) as unknown as {
      follower_id: string;
      created_at: string;
      profiles: { handle: string; display_name: string; avatar_url: string | null };
    }[]
  ).map((r) => ({ follower_id: r.follower_id, created_at: r.created_at, ...r.profiles }));
}

export async function getPendingRequestCount(): Promise<number> {
  const { data: u } = await supabase.auth.getUser();
  const { count, error } = await supabase
    .from('follows')
    .select('*', { count: 'exact', head: true })
    .eq('followee_id', u.user!.id)
    .eq('status', 'pending');
  if (error) return 0;
  return count ?? 0;
}

export async function acceptRequest(followerId: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('follows')
    .update({ status: 'accepted' })
    .eq('follower_id', followerId)
    .eq('followee_id', u.user!.id);
  if (error) throw error;
}

export async function rejectRequest(followerId: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('follows')
    .delete()
    .eq('follower_id', followerId)
    .eq('followee_id', u.user!.id);
  if (error) throw error;
}

// ---- Connection lists ------------------------------------------------------

export type Connection = {
  id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
};

export async function getConnections(
  userId: string,
  type: 'followers' | 'following',
): Promise<Connection[]> {
  const col = type === 'followers' ? 'followee_id' : 'follower_id';
  const otherCol = type === 'followers' ? 'follower_id' : 'followee_id';
  const rel =
    type === 'followers'
      ? 'profiles!follows_follower_id_fkey'
      : 'profiles!follows_followee_id_fkey';
  const { data, error } = await supabase
    .from('follows')
    .select(`${otherCol}, ${rel}(id, handle, display_name, avatar_url)`)
    .eq(col, userId)
    .eq('status', 'accepted');
  if (error) throw error;
  return ((data ?? []) as unknown as { profiles: Connection }[])
    .map((r) => r.profiles)
    .filter(Boolean);
}

export type BlockedMuted = { blocked: Connection[]; muted: Connection[] };

export async function getBlockedAndMuted(): Promise<BlockedMuted> {
  // Via a SECURITY DEFINER RPC — a client-side join to profiles is RLS-filtered, so
  // blocked/muted users (whose profiles aren't otherwise visible) would drop out.
  const { data, error } = await supabase.rpc('get_blocked_muted');
  if (error) throw error;
  const rows = (data ?? []) as ({ kind: 'block' | 'mute' } & Connection)[];
  const pick = (kind: 'block' | 'mute') =>
    rows.filter((r) => r.kind === kind).map(({ id, handle, display_name, avatar_url }) => ({ id, handle, display_name, avatar_url }));
  return { blocked: pick('block'), muted: pick('mute') };
}

// ---- Edit profile ----------------------------------------------------------

/**
 * Rename yourself. Goes through the `change_handle` RPC rather than updating the
 * column directly (that grant is revoked): the RPC enforces the 30-day cooldown and
 * permanently reserves the old handle, so existing @mentions written as raw text
 * can't later be pointed at somebody else. Rejects with a message worth showing.
 */
export async function changeHandle(next: string): Promise<string> {
  const { data, error } = await supabase.rpc('change_handle', { _new: next });
  if (error) throw new Error(error.message || 'Could not change your handle.');
  return data as string;
}

/** True when `handle` is free — respects handles reserved by a previous owner. */
export async function isHandleAvailable(handle: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_handle_available', { _handle: handle });
  if (error) throw error;
  return !!data;
}

export async function updateOwnProfile(patch: {
  display_name?: string;
  bio?: string;
  avatar_url?: string;
}): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase.from('profiles').update(patch).eq('id', u.user!.id);
  if (error) throw error;
}

export async function setPrivacy(isPrivate: boolean): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('profiles')
    .update({ is_private: isPrivate })
    .eq('id', u.user!.id);
  if (error) throw error;
}

export async function setSearchRadius(miles: number): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('profiles')
    .update({ search_radius_miles: miles })
    .eq('id', u.user!.id);
  if (error) throw error;
}

/** Mark the first-run tutorial finished so it never auto-shows again. */
export async function markTutorialComplete(): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('profiles')
    .update({ tutorial_complete: true })
    .eq('id', u.user!.id);
  if (error) throw error;
}

// ---- Analytics -------------------------------------------------------------

export type PostAnalytics = {
  reach: number;
  likes: number;
  skips: number;
  comments: number;
  shares: number;
  like_rate: number | null;
  skip_rate: number | null;
  sample_suppressed: boolean;
};
export async function getPostAnalytics(postId: string): Promise<PostAnalytics> {
  const { data, error } = await supabase.rpc('get_post_analytics', { _post_id: postId });
  if (error) throw error;
  return data![0] as PostAnalytics;
}

export type AccountAnalytics = {
  follower_count: number;
  post_count: number;
  total_reach: number;
  points_balance: number;
  points_lifetime: number;
  distribution_multiplier: number;
  follower_growth: { week: string; new_followers: number }[];
};
export async function getAccountAnalytics(): Promise<AccountAnalytics> {
  const { data, error } = await supabase.rpc('get_account_analytics');
  if (error) throw error;
  return data![0] as AccountAnalytics;
}

/** Everything the per-post insights screen needs, in one call (Part 3). */
export type PostInsights = {
  deck_likes: number;
  deck_skips: number;
  feed_likes: number;
  comments: number;
  reach: number;
  like_rate: number | null;
  /** How many of the creator's previous (up to 10) rateable posts this one beats. */
  better_than: number | null;
  recent_count: number;
  sample_suppressed: boolean;
  min_views: number;
  enough_views: boolean;
  watch: {
    views: number;
    quick_skip_rate: number | null;
    avg_dwell_ms: number | null;
    video_views: number;
    completion_rate: number | null;
    /** Viewers still watching at the start of each second (sparse; seconds ascend). */
    dropoff: { sec: number; watching: number }[];
    dropoff_peak_sec: number | null;
  };
  audience: {
    likers: number;
    age_bands: { band: string; likes: number }[];
    /** Combined under-18 count; null when below the aggregate floor (then inside Other). */
    under18_likes: number | null;
    regions: { region: string; likes: number }[];
    interests: { tag: string; likes: number }[];
  };
  tip: string | null;
};
export async function getPostInsights(postId: string): Promise<PostInsights> {
  const { data, error } = await supabase.rpc('get_post_insights', { _post_id: postId });
  if (error) throw error;
  return data as PostInsights;
}

/** 7/28-day creator overview (Part 3). */
export type OverviewWindow = {
  views: number;
  like_rate: number | null;
  followers_gained: number;
  points_earned: number;
};
export type OverviewPost = {
  post_id: string;
  thumbnail_url: string;
  media_type: 'image' | 'video';
  caption: string | null;
  views: number;
  like_rate: number;
  tip: string | null;
};
export type CreatorOverview = {
  week: OverviewWindow;
  month: OverviewWindow;
  best_post: OverviewPost | null;
  worst_post: OverviewPost | null;
  hours: { hour: number; swipes: number }[];
  top_hour: number | null;
};
export async function getCreatorOverview(): Promise<CreatorOverview> {
  const { data, error } = await supabase.rpc('get_creator_overview');
  if (error) throw error;
  return data as CreatorOverview;
}

export type TagReach = {
  tag: string;
  posts: number;
  reach: number;
  likes: number;
  like_rate: number | null;
};
export async function getTagReach(): Promise<TagReach[]> {
  const { data, error } = await supabase.rpc('get_tag_reach');
  if (error) throw error;
  return (data ?? []) as TagReach[];
}

// ---- Settings actions ------------------------------------------------------

/** "Hide my likes from creators' likers lists" (Part 4B). Default off. */
export async function setHideLikes(hide: boolean): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('profiles')
    .update({ hide_likes: hide })
    .eq('id', u.user!.id);
  if (error) throw error;
}

/** Read the caller's own hide_likes flag (for the settings toggle). */
export async function getHideLikes(): Promise<boolean> {
  // Own-row read via get_my_profile (hide_likes is own-only post column-privacy).
  const { data, error } = await supabase.rpc('get_my_profile');
  if (error) throw error;
  return Boolean((data as { hide_likes: boolean }).hide_likes);
}

export async function changePassword(newPassword: string): Promise<void> {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

/** The signed-in login email, plus a change still waiting for confirmation (if any). */
export async function getLoginEmail(): Promise<{ email: string | null; pending: string | null }> {
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  return { email: data.user?.email ?? null, pending: data.user?.new_email ?? null };
}

/**
 * Start an email change. Nothing changes yet: "Secure email change" is on for the
 * project, so Supabase emails a confirmation link to BOTH the current and the new
 * address, and the switch happens only once both are tapped (the links land on
 * /auth/confirm). Until then the person still logs in with the old address. Calling it
 * again with the same address re-sends the links.
 */
export async function changeEmail(newEmail: string): Promise<void> {
  const { error } = await supabase.auth.updateUser({ email: newEmail.trim().toLowerCase() });
  if (!error) return;
  const msg = error.message.toLowerCase();
  if (error.code === 'email_exists' || msg.includes('already been registered')) {
    throw new Error('That email is already used by another Phixr account.');
  }
  if (error.code === 'over_email_send_rate_limit' || msg.includes('rate limit')) {
    throw new Error('Too many emails sent just now. Wait a few minutes and try again.');
  }
  throw error;
}

/**
 * Kick off a data export. The `data-export` Edge Function builds a JSON archive
 * (profile, posts, comments, follows) plus signed download links for every media object,
 * writes it to the private exports bucket, and returns a short-lived signed link.
 */
export async function requestDataExport(): Promise<{ url: string; mediaCount: number }> {
  const { data, error } = await supabase.functions.invoke('data-export', { body: {} });
  if (error) throw error;
  const res = data as { url?: string; media_count?: number; error?: string };
  if (!res?.url) throw new Error(res?.error ?? 'export_failed');
  return { url: res.url, mediaCount: res.media_count ?? 0 };
}

/**
 * Full account erasure. The `delete-account` Edge Function removes every storage object
 * the user owns (no orphans) and then deletes the auth user (cascading all DB rows);
 * CSAM evidence under legal retention is preserved. Then we sign out locally.
 */
export async function deleteAccount(): Promise<void> {
  const uid = (await supabase.auth.getSession()).data.session?.user.id;
  const { error } = await supabase.functions.invoke('delete-account', { body: {} });
  if (error) {
    const reply = await (error as { context?: Response }).context?.json?.().catch(() => null);
    if ((reply as { error?: string } | null)?.error === 'staff_account') {
      throw new Error('This account works in the Phixr team’s portal, so it can’t be deleted here.');
    }
    throw error;
  }
  // Forget it on this device too, so it isn't offered on the login screen or switcher.
  if (uid) await removeAccount(uid).catch(() => {});
  await supabase.auth.signOut().catch(() => {});
}

/** Record the user's acceptance of a specific Terms/Privacy version (signup + re-accept). */
export async function acceptTerms(version: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) return;
  const { error } = await supabase
    .from('profiles')
    .update({ terms_version: version, terms_accepted_at: new Date().toISOString() })
    .eq('id', u.user.id);
  if (error) throw error;
}

/** Submit an appeal against a moderation action on the user's own content/account. */
export async function submitAppeal(
  targetType: 'post' | 'comment' | 'account',
  targetId: string,
  reason: string,
): Promise<void> {
  const { error } = await supabase.rpc('submit_appeal', {
    _target_type: targetType,
    _target_id: targetId,
    _reason: reason,
  });
  if (error) throw error;
}

/** Sign out every OTHER device (keeps this session). Used by session management. */
export async function signOutOtherSessions(): Promise<void> {
  const { error } = await supabase.auth.signOut({ scope: 'others' });
  if (error) throw error;
  // Signed-out devices must not keep getting this account's notifications.
  const { dropOtherDevices } = await import('@/lib/notifications');
  await dropOtherDevices();
}

/** Devices currently registered for push — a proxy "active devices" list for settings. */
export async function getActiveDevices(): Promise<{ id: string; platform: string; last_seen: string }[]> {
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) return [];
  const { data } = await supabase
    .from('push_tokens')
    .select('token, platform, updated_at')
    .eq('user_id', u.user.id)
    .order('updated_at', { ascending: false });
  return (data ?? []).map((d) => ({ id: d.token as string, platform: (d.platform as string) ?? 'device', last_seen: d.updated_at as string }));
}

/** Part 15: tri-state per-type preference — enforced SERVER-SIDE in send-push. */
export type PrefMode = 'on' | 'off' | 'follows';
export type NotificationPrefs = {
  likes: PrefMode;
  comments: PrefMode;
  reactions: PrefMode;
  mentions: PrefMode;
  follows: PrefMode;
  requests: PrefMode;
  reach: PrefMode;
  messages: PrefMode;
  posts: PrefMode;
  business: PrefMode;
  digest: PrefMode;
};
const DEFAULT_PREFS: NotificationPrefs = {
  likes: 'on',
  comments: 'on',
  reactions: 'on',
  mentions: 'on',
  follows: 'on',
  requests: 'on',
  reach: 'on',
  messages: 'on',
  posts: 'on',
  business: 'on',
  digest: 'on',
};

function normalizePref(v: unknown): PrefMode {
  if (v === false || v === 'off' || v === 'false') return 'off';
  if (v === 'follows') return 'follows';
  return 'on'; // legacy true / missing / anything else
}

export async function getNotificationPrefs(): Promise<NotificationPrefs> {
  const { data: u } = await supabase.auth.getUser();
  const { data } = await supabase
    .from('notification_prefs')
    .select('prefs')
    .eq('user_id', u.user!.id)
    .maybeSingle();
  const raw = (data?.prefs as Record<string, unknown> | null) ?? {};
  const out = { ...DEFAULT_PREFS };
  for (const key of Object.keys(out) as (keyof NotificationPrefs)[]) {
    if (key in raw) out[key] = normalizePref(raw[key]);
  }
  return out;
}

export async function setNotificationPrefs(prefs: NotificationPrefs): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('notification_prefs')
    .upsert({ user_id: u.user!.id, prefs, updated_at: new Date().toISOString() });
  if (error) throw error;
}
