import { getClientSettings } from '@/lib/settings';
import { supabase } from '@/lib/supabase';

/**
 * Promote on the map (3 December). A business buys a sponsored spot for one of its
 * verified places, shown to people searching within 1, 5, 10 or 25 miles of it. The app
 * only makes a pending order; the spot goes live when the server has seen the payment
 * (in-app purchase here, or Stripe on joinphixr.com/promote).
 */

export const SPONSOR_AREAS = [1, 5, 10, 25] as const;
export type SponsorArea = (typeof SPONSOR_AREAS)[number];

/** Words people often search, offered as one-tap choices. */
export const SUGGESTED_WORDS = [
  'coffee', 'cafe', 'breakfast', 'brunch', 'lunch', 'dinner', 'food', 'takeaway',
  'drinks', 'bar', 'dessert', 'shop', 'gym', 'beauty', 'hair', 'things to do',
];

export type SponsorOrder = {
  order_id: string;
  amount_pence: number;
  currency: string;
  weeks: number;
  radius_miles: number;
  keywords: string[];
};

export type Sponsorship = {
  id: string;
  venue_id: string;
  venue_name: string;
  radius_miles: number | null;
  keywords: string[];
  starts_at: string;
  ends_at: string;
  state: 'running' | 'scheduled' | 'ended';
  impressions: number;
  clicks: number;
  paid_with: 'stripe' | 'apple' | 'google' | null;
};

/** Web prices per week in pence, from settings (changeable without an app update). */
export async function getWebPrices(): Promise<Record<number, number>> {
  const s = await getClientSettings();
  const raw = s.sponsor_week_price_pence as Record<string, number> | undefined;
  const out: Record<number, number> = {};
  for (const a of SPONSOR_AREAS) {
    const v = Number(raw?.[String(a)]);
    if (Number.isFinite(v) && v > 0) out[a] = v;
  }
  return out;
}

export async function getMaxWeeks(): Promise<number> {
  const s = await getClientSettings();
  const n = Number(s.sponsor_max_weeks);
  return Number.isFinite(n) && n >= 1 ? Math.min(12, Math.floor(n)) : 4;
}

export function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(pence % 100 === 0 ? 0 : 2)}`;
}

export async function createSponsorOrder(
  venueId: string,
  radiusMiles: number,
  weeks: number,
  keywords: string[],
  provider: 'apple' | 'google' | 'stripe',
): Promise<SponsorOrder> {
  const { data, error } = await supabase.rpc('create_sponsor_order', {
    _venue_id: venueId,
    _radius: radiusMiles,
    _weeks: weeks,
    _keywords: keywords,
    _provider: provider,
  });
  if (error) throw new Error(sponsorError(error.message));
  return data as SponsorOrder;
}

export async function getMySponsorships(): Promise<Sponsorship[]> {
  const { data, error } = await supabase.rpc('get_my_sponsorships');
  if (error) throw error;
  return (data ?? []) as Sponsorship[];
}

/** The server's refusals, in plain words. */
export function sponsorError(message: string): string {
  if (/business account/i.test(message)) return 'Promotions need a business account.';
  if (/verified/i.test(message)) return 'Only a place you’ve verified can be promoted.';
  if (/over-18/i.test(message)) return 'Promotions are for over-18s.';
  if (/weeks/i.test(message)) return 'Choose fewer weeks.';
  return 'Couldn’t start the promotion. Please try again.';
}

/** Tidy one typed word the way the server will: lower case, trimmed, 2–30 letters. */
export function cleanWord(raw: string): string | null {
  const w = raw.trim().toLowerCase();
  return w.length >= 2 && w.length <= 30 ? w : null;
}
