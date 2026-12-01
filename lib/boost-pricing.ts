/**
 * Boost pricing (build 8): pure maths, no imports, so it is unit-testable
 * without the supabase/native module chain. Must mirror the server's
 * create_boost: cost = ceil(impressions × boost_points_per_1k / 1000).
 */

/** The points price of an impression package: ceil(per-1k rate, pro-rata). */
export function boostPointsCost(impressions: number, pointsPer1k: number): number {
  return Math.ceil((impressions * pointsPer1k) / 1000);
}
