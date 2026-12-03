import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { supabase } from '@/lib/supabase';

const BATCH = 100;

/** Of these posts, the ones I've liked (swiped right). Only my own swipes are readable. */
async function likedAmong(ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += BATCH) {
    const { data, error } = await supabase
      .from('swipes')
      .select('post_id')
      .eq('direction', 'right')
      .in('post_id', ids.slice(i, i + BATCH));
    if (error) throw error;
    for (const r of (data ?? []) as { post_id: string }[]) out.add(r.post_id);
  }
  return out;
}

/**
 * Posts in a grid I've already liked, for the small orange heart. Checked again every
 * time the screen comes back into view, so a post liked after tapping into it shows its
 * heart on return (report 115: liked on the tag page, no heart when back).
 */
export function useMyLikes(ids: string[]): Set<string> {
  const [liked, setLiked] = useState<Set<string>>(() => new Set());
  const key = ids.join(',');
  useFocusEffect(
    useCallback(() => {
      if (!key) return;
      let alive = true;
      likedAmong(key.split(','))
        .then((s) => alive && setLiked(s))
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [key]),
  );
  return liked;
}
