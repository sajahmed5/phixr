import { signMediaPaths } from '@/lib/media';
import { getPostPlaces, type PostPlace } from '@/lib/places';
import { supabase } from '@/lib/supabase';
import { findOrCreateTag } from '@/lib/tags';

export type MyPost = {
  id: string;
  thumbnail_url: string; // signed for display
  media_type: 'image' | 'video';
  moderation_status: 'approved' | 'flagged' | 'pending' | 'removed';
  visibility: 'public' | 'private';
  created_at: string;
};

export type EditablePost = {
  id: string;
  preview_url: string; // signed still: the photo itself, or a video's cover frame
  media_type: 'image' | 'video';
  caption: string;
  alt_text: string;
  visibility: 'public' | 'private' | 'groups';
  tags: { name: string; source: 'user' | 'vision' | 'geo' }[];
};

/** The signed-in user's own posts (all statuses/visibilities), newest first. */
export async function getMyPosts(): Promise<MyPost[]> {
  const { data: userData } = await supabase.auth.getUser();
  const uid = userData.user?.id;
  if (!uid) return [];
  const { data, error } = await supabase
    .from('posts')
    .select('id, thumbnail_url, media_type, moderation_status, visibility, created_at')
    .eq('user_id', uid)
    .order('created_at', { ascending: false });
  if (error) throw error;
  const rows = (data ?? []) as MyPost[];
  const signed = await signMediaPaths(rows.map((r) => r.thumbnail_url));
  return rows.map((r) => ({ ...r, thumbnail_url: signed.get(r.thumbnail_url) ?? r.thumbnail_url }));
}

/** Load a post the caller owns, with its tags, for editing. */
export async function getPostForEdit(id: string): Promise<EditablePost> {
  const { data, error } = await supabase
    .from('posts')
    .select(
      'id, media_url, thumbnail_url, media_type, caption, alt_text, visibility, post_tags(source, tags(name))',
    )
    .eq('id', id)
    .single();
  if (error) throw error;
  // Supabase types the to-one `tags` relationship loosely (object or array) — normalise.
  type TagRel = { name: string } | { name: string }[] | null;
  const row = data as unknown as {
    id: string;
    media_url: string;
    thumbnail_url: string;
    media_type: 'image' | 'video';
    caption: string | null;
    alt_text: string | null;
    visibility: 'public' | 'private' | 'groups';
    post_tags: { source: 'user' | 'vision' | 'geo'; tags: TagRel }[];
  };
  // An <Image> can't draw a video file; it just stays black.
  const still = row.media_type === 'video' ? row.thumbnail_url : row.media_url;
  const signed = await signMediaPaths([still]);
  const tags = (row.post_tags ?? [])
    .map((pt) => {
      const t = Array.isArray(pt.tags) ? pt.tags[0] : pt.tags;
      return t?.name ? { name: t.name, source: pt.source } : null;
    })
    .filter((t): t is { name: string; source: 'user' | 'vision' | 'geo' } => t !== null);
  return {
    id: row.id,
    preview_url: signed.get(still) ?? still,
    media_type: row.media_type,
    caption: row.caption ?? '',
    alt_text: row.alt_text ?? '',
    visibility: row.visibility,
    tags,
  };
}

/** A post shown in the read-only viewer (another user's post opened from their grid). */
/** Only these may leave the app. */
export async function isPublicPost(id: string): Promise<boolean> {
  const { data, error } = await supabase.from('posts').select('visibility').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data as { visibility?: string } | null)?.visibility === 'public';
}

export type PostDetail = {
  id: string;
  media_url: string; // signed
  media_type: 'image' | 'video';
  caption: string | null;
  visibility: 'public' | 'private' | 'groups';
  sensitive: boolean;
  like_count: number;
  skip_count: number;
  comment_count: number;
  tags: string[];
  handle: string;
  display_name: string;
  user_id: string;
  /** The caller's own swipe on this post, so the viewer can show like/skip as a toggle. */
  my_direction: 'left' | 'right' | null;
  /** Video text/sticker overlays (raw jsonb); parse with parseVideoOverlays. */
  overlays: unknown;
  /** Display name of the tagged place, if the poster attached one (#61). */
  location_label: string | null;
  /** Where it was, resolved for display + the place page (null = nothing to say). */
  place: PostPlace | null;
  /** When it was posted — shown under the place (Saj chose posted, not taken, date). */
  created_at: string;
};

/** Load a single post for the read-only viewer, with counts + tags. RLS hides ones you can't see. */
export async function getPostDetail(id: string): Promise<PostDetail | null> {
  const { data, error } = await supabase
    .from('posts')
    .select(
      'id, media_url, media_type, caption, visibility, sensitive, like_count, skip_count, comment_count, user_id, overlays, location_label, created_at, profiles!posts_user_id_fkey(handle, display_name), post_tags(tags(name))',
    )
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  type NameRel = { name: string } | { name: string }[] | null;
  type ProfRel = { handle: string; display_name: string } | { handle: string; display_name: string }[];
  const row = data as unknown as {
    id: string;
    media_url: string;
    media_type: 'image' | 'video';
    caption: string | null;
    visibility: 'public' | 'private' | 'groups';
    sensitive: boolean;
    like_count: number;
    skip_count: number;
    comment_count: number;
    user_id: string;
    profiles: ProfRel;
    post_tags: { tags: NameRel }[];
  };
  const prof = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
  const tags = (row.post_tags ?? [])
    .map((pt) => {
      const t = Array.isArray(pt.tags) ? pt.tags[0] : pt.tags;
      return t?.name ?? null;
    })
    .filter((n): n is string => !!n);
  const [signed, places] = await Promise.all([
    signMediaPaths([row.media_url]),
    // A failed place lookup costs the location row, never the post.
    getPostPlaces([row.id]).catch(() => new Map<string, PostPlace>()),
  ]);
  // My own swipe on this post (own rows only under RLS) → drives the like/skip toggle.
  const { data: auth } = await supabase.auth.getUser();
  let myDirection: 'left' | 'right' | null = null;
  if (auth.user?.id) {
    const { data: sw } = await supabase
      .from('swipes')
      .select('direction')
      .eq('post_id', id)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    myDirection = (sw?.direction as 'left' | 'right' | undefined) ?? null;
  }
  return {
    id: row.id,
    media_url: signed.get(row.media_url) ?? row.media_url,
    media_type: row.media_type,
    caption: row.caption,
    visibility: row.visibility,
    sensitive: row.sensitive ?? false,
    like_count: row.like_count ?? 0,
    skip_count: row.skip_count ?? 0,
    comment_count: row.comment_count ?? 0,
    tags,
    handle: prof?.handle ?? '',
    display_name: prof?.display_name ?? '',
    user_id: row.user_id,
    my_direction: myDirection,
    overlays: (row as Record<string, unknown>).overlays ?? [],
    location_label: ((row as Record<string, unknown>).location_label as string | null) ?? null,
    place: places.get(row.id) ?? null,
    created_at: (row as Record<string, unknown>).created_at as string,
  };
}

/** File a report against a post. Mirrors reportUser/reportComment (RLS-guarded insert). */
// ---- carousel extras ---------------------------------------------------------
/** One extra carousel item (position >= 1; the post row itself is item 0). */
export type PostMediaItem = {
  post_id: string;
  position: number;
  media_url: string; // signed for display
  thumbnail_url: string;
  media_type: 'image' | 'video';
};

/** Extra media for one post, ordered. Empty for single-media posts. */
export async function getPostExtras(postId: string): Promise<PostMediaItem[]> {
  const map = await getExtrasForPosts([postId]);
  return map.get(postId) ?? [];
}

/** Batch: extra media for many posts (Following feed). RLS hides invisible posts. */
export async function getExtrasForPosts(ids: string[]): Promise<Map<string, PostMediaItem[]>> {
  const out = new Map<string, PostMediaItem[]>();
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from('post_media')
    .select('post_id, position, media_url, thumbnail_url, media_type')
    .in('post_id', ids)
    .order('position', { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as PostMediaItem[];
  if (rows.length === 0) return out;
  const signed = await signMediaPaths(rows.map((r) => r.media_url));
  for (const r of rows) {
    const item = { ...r, media_url: signed.get(r.media_url) ?? r.media_url };
    const list = out.get(r.post_id) ?? [];
    list.push(item);
    out.set(r.post_id, list);
  }
  return out;
}

/** Delete one of my own posts (cascades comments/swipes/tags/bookmarks). */
export async function deletePost(id: string): Promise<void> {
  const { error } = await supabase.rpc('delete_post', { _id: id });
  if (error) throw error;
}

export async function reportPost(postId: string, reason: string, detail?: string): Promise<void> {
  const { data: auth } = await supabase.auth.getUser();
  const reporterId = auth.user?.id;
  if (!reporterId) throw new Error('Not authenticated');
  const { error } = await supabase.from('reports').insert({
    reporter_id: reporterId,
    target_type: 'post',
    target_id: postId,
    reason,
    detail: detail ?? null,
    status: 'open',
  });
  if (error) throw error;
}

export type UpdatePostInput = {
  caption: string;
  altText: string;
  visibility: 'public' | 'private' | 'groups';
  tags: { name: string; source: 'user' | 'vision' | 'geo' }[];
};

/**
 * Update caption / alt / visibility and reconcile tags. Visibility takes effect at the
 * DB immediately: get_deck/get_following_deck read `visibility` live, so a now-private
 * post drops out of other users' worldwide decks on their next fetch. (Media is not
 * editable — no media columns are touched.)
 */
export async function updatePost(id: string, input: UpdatePostInput): Promise<void> {
  const { error } = await supabase
    .from('posts')
    .update({
      caption: input.caption.trim() || null,
      alt_text: input.altText.trim() || null,
      // A close-friends post keeps its groups; there's no changing that here.
      ...(input.visibility === 'groups' ? {} : { visibility: input.visibility }),
    })
    .eq('id', id);
  if (error) throw error;

  // Reconcile tags: resolve names → ids, then replace the post's tag set.
  const resolved = await Promise.all(
    input.tags.map(async (t) => ({ tag: await findOrCreateTag(t.name), source: t.source })),
  );
  const seen = new Set<string>();
  const rows = resolved
    .filter((r) => (seen.has(r.tag.id) ? false : (seen.add(r.tag.id), true)))
    .map((r) => ({ post_id: id, tag_id: r.tag.id, source: r.source }));

  const { error: delErr } = await supabase.from('post_tags').delete().eq('post_id', id);
  if (delErr) throw delErr;
  if (rows.length) {
    const { error: insErr } = await supabase.from('post_tags').insert(rows);
    if (insErr) throw insErr;
  }
}

// ---------------------------------------------------------------------------
// Part 14E accessibility: creator-editable video captions. Auto-generation
// plugs in later through the same set function.
// ---------------------------------------------------------------------------
export async function getVideoCaptions(postId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('get_video_captions', { _post_id: postId });
  if (error) throw error;
  return (data as string | null) ?? null;
}

export async function setVideoCaptions(postId: string, captions: string | null): Promise<void> {
  const { error } = await supabase.rpc('set_video_captions', { _post_id: postId, _captions: captions });
  if (error) throw error;
}
