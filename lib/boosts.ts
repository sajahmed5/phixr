import { supabase } from '@/lib/supabase';

/**
 * Boosts (build 8: impression packages). One system for everyone: a boost
 * shows a public post more often in the deck to a chosen adult audience until
 * it reaches a bought impression target, always labelled "Boosted". Every
 * deck card is a real swipe decision, so an impression is an honest unit.
 * Paid with points here, or with money through the store (lib/iap.ts).
 */

export type BoostEstimate = { audience_size: number; est_daily_views: number };

export type MyBoost = {
  id: string;
  post_id: string;
  status: 'active' | 'ended' | 'cancelled';
  starts_at: string;
  ends_at: string;
  days: number;
  points_cost: number;
  age_bands: string[];
  region_label: string | null;
  served_impressions: number;
  /** Impressions bought (null on legacy day-based boosts). */
  target_impressions: number | null;
  window_views: number;
  window_likes: number;
  points_per_like: number | null;
  thumbnail_url: string;
  media_type: 'image' | 'video';
  caption: string | null;
};

export const ADULT_BANDS = ['18-24', '25-34', '35-44', '45-54', '55+'] as const;

export { boostPointsCost } from '@/lib/boost-pricing';

/** Labelled estimate shown BEFORE confirming — matching adults + a rough daily figure. */
export async function estimateBoostReach(
  ageBands: string[],
  regionLabel: string | null,
  tagIds: string[],
): Promise<BoostEstimate> {
  const { data, error } = await supabase.rpc('estimate_boost_reach', {
    _age_bands: ageBands,
    _region_label: regionLabel,
    _tag_ids: tagIds,
  });
  if (error) throw error;
  return (data?.[0] ?? { audience_size: 0, est_daily_views: 0 }) as BoostEstimate;
}

/** Buy an impression package with points. The server enforces every rule
 *  (adult owner, public approved post, one active boost per post, balance). */
export async function createBoost(
  postId: string,
  impressions: number,
  ageBands: string[],
  regionLabel: string | null,
  tagIds: string[],
): Promise<string> {
  const { data, error } = await supabase.rpc('create_boost', {
    _post_id: postId,
    _impressions: impressions,
    _age_bands: ageBands,
    _region_label: regionLabel,
    _tag_ids: tagIds,
  });
  if (error) throw error;
  // Launch funnel (brief 10): first boost — count only, no post/targeting data.
  const { data: u } = await supabase.auth.getUser();
  if (u.user?.id) {
    const { trackFirst } = await import('@/lib/analytics');
    void trackFirst(u.user.id, 'first_boost');
  }
  return data as string;
}

/** Stop a running boost; the unserved share of a points purchase is refunded. */
export async function cancelBoost(boostId: string): Promise<void> {
  const { error } = await supabase.rpc('cancel_boost', { _boost_id: boostId });
  if (error) throw error;
}

/** The caller's boosts with window results (views, likes, points per like). */
export async function getMyBoosts(limit = 20): Promise<MyBoost[]> {
  const { data, error } = await supabase.rpc('get_my_boosts', { _limit: limit });
  if (error) throw error;
  return (data ?? []) as MyBoost[];
}
