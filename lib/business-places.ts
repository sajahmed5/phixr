import { unclaimVenue } from '@/lib/business';
import { supabase } from '@/lib/supabase';

/**
 * A business's places: claims of places Google or Apple list, and places it added itself.
 * An added place is private until a moderator approves it; only then does it become a
 * real place on the map. Homes are never added (docs/business-verification-plan.md).
 */

export type PlaceKind = 'office' | 'open' | 'opening_soon';
export type PlaceStatus = 'waiting' | 'more_info' | 'approved' | 'rejected';
export type CategoryGroup = 'food' | 'drink' | 'shops' | 'todo' | 'other';

export type BusinessPlace = {
  source: 'claim' | 'added';
  /** The venue for a claim; the application for an added place. */
  id: string;
  name: string;
  address: string | null;
  lat: number | null;
  lon: number | null;
  kind: PlaceKind | null;
  category_group: CategoryGroup | null;
  status: PlaceStatus;
  reason: string | null;
  /** When they last confirmed being there with this phone. */
  here_at?: string | null;
};

export type PlaceFields = {
  name: string;
  address: string;
  lat: number;
  lon: number;
  kind: PlaceKind;
  category_group: CategoryGroup;
  not_home: boolean;
};

export const KIND_OPTIONS: { key: PlaceKind; label: string; hint: string }[] = [
  { key: 'open', label: 'Open to customers', hint: 'People can visit now.' },
  { key: 'office', label: 'Office', hint: 'Staff work there. Customers don’t usually visit.' },
  { key: 'opening_soon', label: 'Opening soon', hint: 'Not open yet. You can change this when it opens.' },
];

export const KIND_LINE: Record<PlaceKind, string | null> = {
  open: null,
  office: 'Office, not usually open to visitors',
  opening_soon: 'Opening soon',
};

export const GROUP_OPTIONS: { key: CategoryGroup; label: string }[] = [
  { key: 'food', label: 'Food' },
  { key: 'drink', label: 'Drink' },
  { key: 'shops', label: 'Shop' },
  { key: 'todo', label: 'Things to do' },
  { key: 'other', label: 'Something else' },
];

export const PLACE_STATUS: Record<PlaceStatus, string> = {
  waiting: 'Being checked',
  more_info: 'We need a bit more',
  approved: 'Approved',
  rejected: 'Not approved',
};

export async function getMyPlaces(): Promise<BusinessPlace[]> {
  const { data, error } = await supabase.rpc('get_my_business_places');
  if (error) throw error;
  return (data ?? []) as BusinessPlace[];
}

/** Add a place (no id), or change one that isn't approved yet. */
export async function savePlace(id: string | null, fields: PlaceFields): Promise<void> {
  const { error } = await supabase.rpc('save_business_place', { _id: id, _fields: fields });
  if (error) throw error;
}

export async function removePlace(p: BusinessPlace): Promise<void> {
  if (p.source === 'claim') return unclaimVenue(p.id);
  const { error } = await supabase.rpc('remove_business_place', { _id: p.id });
  if (error) throw error;
}

/** Ask again for a listed place that wasn't approved. */
export async function reclaim(venueId: string): Promise<void> {
  const { error } = await supabase.rpc('claim_venue', { _venue_id: venueId });
  if (error) throw error;
}

/** "I'm here now": true when this phone is at the place. Only that it was is kept. */
export async function confirmHere(p: BusinessPlace, at: { lat: number; lon: number }): Promise<boolean> {
  const { data, error } = await supabase.rpc('confirm_at_place', {
    _subject: p.source === 'claim' ? 'claim' : 'place',
    _id: p.id,
    _lat: at.lat,
    _lon: at.lon,
  });
  if (error) throw error;
  return data === true;
}

/** An "opening soon" place has opened. */
export async function markOpen(venueId: string): Promise<void> {
  const { error } = await supabase.rpc('open_business_place', { _venue_id: venueId });
  if (error) throw error;
}

/** Server refusals, in words for the person adding a place. */
export function placeError(e: unknown): string {
  const raw = e && typeof e === 'object' && 'message' in e ? String(e.message) : '';
  if (raw.includes('too many pending')) {
    return 'You have as many places waiting as you can have at once. Wait for one to be approved, or remove one.';
  }
  if (raw.includes('not for homes')) return 'Homes can’t be added.';
  if (raw.includes('missing name')) return 'Add the place’s name.';
  if (raw.includes('missing address')) return 'Add the full address.';
  if (raw.includes('missing kind')) return 'Choose what this place is.';
  if (raw.includes('presence: too many')) return 'You’ve tried this a lot today. Try again tomorrow.';
  if (raw.includes('presence: not open')) return 'This place isn’t being checked right now.';
  if (raw.includes('presence: no position')) return 'We don’t have a spot on the map for this place. Add proof instead.';
  if (raw.includes('missing pin')) return 'Put the pin on the map.';
  if (raw.includes('owned by a verified')) return 'A verified business already has this place.';
  if (raw.includes('can\'t be changed')) return 'This place can’t be changed right now.';
  if (raw.includes('not a business') || raw.includes('business account')) {
    return 'This is for business accounts. Switch in Settings → Business account.';
  }
  return 'Something went wrong. Check your connection and try again.';
}
