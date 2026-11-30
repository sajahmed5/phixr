import { supabase } from '@/lib/supabase';

/**
 * Kinds of place for the Local map's filter (report 114). Worked out from the place's
 * own type (Google or Apple style names), which is finer than the Food/Drink/Shops chips.
 */
export type PlaceKindKey = 'cafe' | 'restaurant' | 'bar' | 'clothes' | 'shop' | 'fitness' | 'park' | 'sights' | 'other';

export const PLACE_KINDS: { key: PlaceKindKey; label: string }[] = [
  { key: 'cafe', label: 'Cafés' },
  { key: 'restaurant', label: 'Restaurants' },
  { key: 'bar', label: 'Bars' },
  { key: 'clothes', label: 'Clothes' },
  { key: 'shop', label: 'Other shops' },
  { key: 'fitness', label: 'Gyms and beauty' },
  { key: 'park', label: 'Parks' },
  { key: 'sights', label: 'Things to see' },
  { key: 'other', label: 'Everything else' },
];

export function placeKind(category: string | null | undefined): PlaceKindKey {
  const c = (category ?? '').toLowerCase();
  if (!c) return 'other';
  if (/cafe|coffee|tea_house|bakery|dessert|ice_cream|juice|bubble_tea/.test(c)) return 'cafe';
  if (/(^|_)bar$|pub$|night_?club|brewery|winery|wine_bar|nightlife/.test(c)) return 'bar';
  if (/restaurant|meal_|^food$|food_court|deli|sandwich|takeaway|diner/.test(c)) return 'restaurant';
  if (/cloth|apparel|fashion|shoe|boutique|jewel/.test(c)) return 'clothes';
  if (/gym|fitness|spa$|salon|beauty|barber|hair|nail/.test(c)) return 'fitness';
  if (/park(?!ing)|garden|playground|beach|hiking|nature|forest/.test(c)) return 'park';
  if (/museum|gallery|attraction|theat|cinema|movie|zoo|aquarium|stadium|castle|landmark|event_venue|bowling/.test(c)) return 'sights';
  if (/store|shop|market|mall|florist|grocery/.test(c)) return 'shop';
  return 'other';
}

/** Venue id → kind. Venues are public; asked for only while a kind is chosen. */
export async function getVenueKinds(ids: string[]): Promise<Map<string, PlaceKindKey>> {
  const out = new Map<string, PlaceKindKey>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from('venues').select('id, category').in('id', ids.slice(i, i + 100));
    if (error) throw error;
    for (const v of (data ?? []) as { id: string; category: string | null }[]) out.set(v.id, placeKind(v.category));
  }
  return out;
}

export type MapFilter = { photos: boolean; businesses: boolean; kinds: PlaceKindKey[] };
export const NO_FILTER: MapFilter = { photos: true, businesses: true, kinds: [] };
export const filterCount = (f: MapFilter) => (f.photos ? 0 : 1) + (f.businesses ? 0 : 1) + f.kinds.length;
