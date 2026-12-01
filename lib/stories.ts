import { isStoragePath, signMediaPaths } from '@/lib/media';
import { startDirect, sendMessage } from '@/lib/messages';
import { supabase } from '@/lib/supabase';

export type RailItem = {
  user_id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  has_story: boolean;
  has_unviewed: boolean;
  latest_at: string | null;
  is_self: boolean;
};

export type Story = {
  id: string;
  media_url: string;
  thumbnail_url: string;
  media_type: 'image' | 'video';
  overlay_text: string | null;
  created_at: string;
  expires_at: string;
  viewed: boolean;
  is_self: boolean;
};

export type StoryViewer = {
  viewer_id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  viewed_at: string;
};

export async function getStoriesRail(): Promise<RailItem[]> {
  const { data, error } = await supabase.rpc('get_stories_rail');
  if (error) throw error;
  return (data ?? []) as RailItem[];
}

export async function getUserStories(userId: string): Promise<Story[]> {
  const { data, error } = await supabase.rpc('get_user_stories', { _user_id: userId });
  if (error) throw error;
  const stories = (data ?? []) as Story[];
  // Only media_url is displayed by the viewer — thumbnails were signed and never used.
  const paths = stories.map((s) => s.media_url).filter((p) => p && isStoragePath(p));
  if (paths.length === 0) return stories;
  const signed = await signMediaPaths(paths);
  return stories.map((s) => ({
    ...s,
    media_url: signed.get(s.media_url) ?? s.media_url,
  }));
}

export async function markStoryViewed(storyId: string): Promise<void> {
  await supabase.rpc('mark_story_viewed', { _story_id: storyId });
}

/** Delete one of your own stories (expires it now; the reaper cleans the media). */
export async function deleteStory(storyId: string): Promise<void> {
  const { error } = await supabase.rpc('delete_story', { _story_id: storyId });
  if (error) throw error;
}

export async function getStoryViewers(storyId: string): Promise<StoryViewer[]> {
  const { data, error } = await supabase.rpc('get_story_viewers', { _story_id: storyId });
  if (error) throw error;
  return (data ?? []) as StoryViewer[];
}

export async function createStory(
  mediaUrl: string,
  thumbnailUrl: string,
  mediaType: 'image' | 'video',
  durationSeconds?: number,
  overlay?: string,
  /** 'default' follows your account's public/followers rules; 'groups' limits
   *  the story to the given audience groups (Part 4A). */
  audience: 'default' | 'groups' = 'default',
  groupIds?: string[],
): Promise<string> {
  const { data, error } = await supabase.rpc('create_story', {
    _media_url: mediaUrl,
    _thumbnail_url: thumbnailUrl,
    _media_type: mediaType,
    _duration_seconds: durationSeconds ?? null,
    _overlay: overlay ?? null,
    _audience: audience,
    _group_ids: audience === 'groups' ? (groupIds ?? []) : null,
  });
  if (error) throw error;
  return data as string;
}

const STORY_REPLY = '↩️ Replied to your story: ';

/** A story reply is stored in the owner's words; its sender sees "their story". */
export const ownWords = (body: string, mine: boolean) =>
  mine && body.startsWith(STORY_REPLY) ? `↩️ Replied to their story: ${body.slice(STORY_REPLY.length)}` : body;

/** Swipe-up reply: a direct message to the story's owner, referencing the story. */
export async function replyToStory(ownerId: string, text: string): Promise<void> {
  const cid = await startDirect(ownerId);
  await sendMessage(cid, { body: `${STORY_REPLY}${text}` });
}
