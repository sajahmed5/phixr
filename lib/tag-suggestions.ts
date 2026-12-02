import { supabase } from '@/lib/supabase';

/** Someone to tag after "@": a person you follow, or who follows you, or both. */
export type TagSuggestion = {
  id: string;
  handle: string;
  display_name: string | null;
  avatar_url: string | null;
  relation: 'mutual' | 'following' | 'follower';
};

/**
 * People to tag, for the letters typed after "@" (public.tag_suggestions). With a post,
 * only people who can see that post are listed.
 */
export async function fetchTagSuggestions(query: string, postId?: string | null): Promise<TagSuggestion[]> {
  const { data, error } = await supabase.rpc('tag_suggestions', {
    _q: query,
    _post_id: postId ?? null,
    _limit: 6,
  });
  if (error) throw error;
  return (data ?? []) as TagSuggestion[];
}

export function relationLabel(r: TagSuggestion['relation']): string {
  return r === 'mutual' ? 'You follow each other' : r === 'following' ? 'You follow' : 'Follows you';
}
