import AsyncStorage from '@react-native-async-storage/async-storage';

import { withLocationLabels, type DeckCard, type FetchBatch } from '@/lib/deck';
import { resolveThumbMedia, signMediaPaths } from '@/lib/media';
import { getCurrentCoords } from '@/lib/location';
import { supabase } from '@/lib/supabase';

export type SearchMode = 'worldwide' | 'local' | 'tags' | 'accounts';

export type SearchPost = DeckCard & {
  /** Local search only: real distance to the venue (or the business's nearest branch). */
  distance_m?: number | null;
  venue_name?: string | null;
  /** Local search only (#73): the tagged venue, for grouping results by place. */
  venue_id?: string | null;
  venue_is_business?: boolean | null;
};

/** Category filter chips (brief 7A). null = everything. */
export type CategoryKey = 'food' | 'drink' | 'shops' | 'todo';
/**
 * The chips as the server takes them: one or more keys comma-joined ("food,drink",
 * #90 — chips can be combined; a post matches ANY of them), or null for none.
 */
export type SearchCategory = string | null;
export const SEARCH_CATEGORIES: { key: CategoryKey; label: string }[] = [
  { key: 'food', label: 'Food' },
  { key: 'drink', label: 'Drink' },
  { key: 'shops', label: 'Shops' },
  { key: 'todo', label: 'Things to do' },
];

/** Selected chips → the server value. Always in chip order, so the same set is one key. */
export function categoryParam(keys: readonly CategoryKey[]): SearchCategory {
  const set = new Set(keys);
  const ordered = SEARCH_CATEGORIES.map((c) => c.key).filter((k) => set.has(k));
  return ordered.length ? ordered.join(',') : null;
}

/** The server value (or a route param) → the chips it names; unknown keys dropped. */
export function parseCategories(value?: string | null): CategoryKey[] {
  const wanted = new Set((value ?? '').split(',').map((k) => k.trim()));
  return SEARCH_CATEGORIES.map((c) => c.key).filter((k) => wanted.has(k));
}

/** A paid placement in local search (brief 7D): always labelled, real distance. */
export type SponsoredResult = {
  id: string;
  business_id: string;
  business_handle: string;
  venue_id: string;
  venue_name: string;
  venue_category: string | null;
  distance_m: number;
  /** Stage 1: the venue's public coordinates, so the map can pin a sponsored
   *  placement even when no organic pin exists for it. */
  venue_lat: number | null;
  venue_lon: number | null;
};

export async function getSponsoredResults(q: string): Promise<SponsoredResult[]> {
  const { data, error } = await supabase.rpc('get_sponsored_results', { _q: q });
  if (error) return [];
  return (data ?? []) as SponsoredResult[];
}

export function recordSponsoredClick(id: string): void {
  void supabase.rpc('record_sponsored_click', { _id: id }).then(() => {}, () => {});
}

/** Map pins (brief 7B): venues only — never a person's location. */
export type MapVenue = {
  id: string;
  name: string;
  category: string | null;
  category_group: string;
  lat: number;
  lon: number;
  post_count: number;
  like_rate: number | null;
  distance_m: number;
};

export async function getMapVenues(limit = 200): Promise<MapVenue[]> {
  const { data, error } = await supabase.rpc('get_map_venues', { _limit: limit });
  if (error) throw error;
  return (data ?? []) as MapVenue[];
}

/**
 * One pin on the query-aware Local map (#71/#72). 'venue' pins carry lat/lon and
 * count only the posts matching the live query/chip; 'cell' pins are coarse
 * ~1km clusters of located posts with no venue — the client decodes `cell` to
 * place them, so no exact position ever leaves the server.
 */
export type MapPin = {
  /** Stage 3: 'venue_part' — a venue's matching posts in one ~300m fine cell
   *  (`cell`), so a big venue like a park splits into areas when zoomed in.
   *  'cell_part' — untagged posts in one fine cell (`cell`) inside the coarse
   *  cell `id`; the 'cell' row for that coarse cell still counts them too. */
  kind: 'venue' | 'cell' | 'venue_part' | 'cell_part';
  id: string;
  name: string | null;
  category_group: string | null;
  lat: number | null;
  lon: number | null;
  post_count: number;
  is_business: boolean;
  like_rate: number | null;
  distance_m: number | null;
  cell: string | null;
  /** Stage 1 (pin budget): when the venue's newest matching post was made. */
  last_post_at: string | null;
  /** Venue rows: the best-liked matching post's thumbnail (a storage path to
   *  sign), shown as a photo pin at street zoom. */
  thumb_path?: string | null;
};

/** `since` (ISO time): only posts made after it — the map's "This week". */
export async function getMapPins(q: string, category: SearchCategory, since: string | null = null): Promise<MapPin[]> {
  const { data, error } = await supabase.rpc('get_map_pins', {
    _q: q.trim() || null,
    _category: category,
    _since: since,
  });
  if (error) throw error;
  return (data ?? []) as MapPin[];
}

/**
 * #82: photo pins for the area the map is SHOWING, anywhere in the world (scroll to
 * Bangkok, see Bangkok). Same filters and privacy as getMapPins; only the area differs.
 */
export async function getMapPinsInView(
  bounds: MapBounds,
  q: string,
  category: SearchCategory,
  since: string | null = null,
): Promise<MapPin[]> {
  const box = { _north: bounds.north, _south: bounds.south, _east: bounds.east, _west: bounds.west };
  const filters = { _q: q.trim() || null, _category: category };
  const [photos, businesses] = await Promise.all([
    supabase.rpc('get_map_pins_in_view', { ...box, ...filters, _since: since }),
    // Approved businesses, so one with no photos yet still has a plain pin. "This week"
    // is about photos. A failure here must not lose the photo pins.
    since ? null : supabase.rpc('get_business_pins', { ...box, ...filters }),
  ]);
  if (photos.error) throw photos.error;
  const pins = (photos.data ?? []) as MapPin[];
  const onMap = new Set(pins.filter((p) => p.kind === 'venue').map((p) => p.id));
  const plain = ((businesses?.data ?? []) as Pick<MapPin, 'id' | 'name' | 'category_group' | 'lat' | 'lon'>[])
    .filter((b) => !onMap.has(b.id))
    .map(
      (b): MapPin => ({
        ...b,
        kind: 'venue',
        post_count: 0,
        is_business: true,
        like_rate: null,
        distance_m: null,
        cell: null,
        last_post_at: null,
      }),
    );
  return [...pins, ...plain];
}

/**
 * A real place (Apple Maps) matching the search, for the Local map's hollow
 * "be the first" pins (Stage 2). `venue_id` is set when Phixr already knows
 * the place — `post_count` is then its public photo count (which may be photos
 * that just don't match this search).
 */
export type PlaceSuggestion = {
  provider: string;
  provider_place_id: string;
  name: string;
  category: string | null;
  category_group: string;
  address: string | null;
  lat: number;
  lon: number;
  venue_id: string | null;
  post_count: number;
};

export type MapBounds = { north: number; south: number; east: number; west: number };

export async function getPlaceSuggestions(
  q: string,
  category: SearchCategory,
  bounds: MapBounds,
): Promise<PlaceSuggestion[]> {
  const { data, error } = await supabase.functions.invoke('places', {
    body: { action: 'suggest', query: q.trim() || undefined, category: category ?? undefined, ...bounds },
  });
  if (error) throw error;
  return ((data as { places?: PlaceSuggestion[] })?.places ?? []).filter(
    (p) => typeof p.lat === 'number' && typeof p.lon === 'number' && !!p.provider_place_id,
  );
}

/** The caller's own Local search centre (a relocated centre, else their location). */
export async function getMySearchCentre(): Promise<{ lat: number; lon: number } | null> {
  const { data, error } = await supabase.rpc('get_my_search_centre');
  if (error) return null;
  const row = (data as { lat: number; lon: number }[] | null)?.[0];
  return row && typeof row.lat === 'number' && typeof row.lon === 'number' ? row : null;
}

export type CellPost = {
  id: string;
  thumbnail_url: string;
  media_type: 'image' | 'video';
  like_count: number;
  location_label: string | null;
};

/** The photos behind a cluster pin (venueless by construction). */
export async function getCellPosts(
  cellId: string,
  q: string,
  category: SearchCategory,
  limit = 12,
  /** Coarse cells only: leave out posts that have a ~300m square (they show
   *  as their own area pins). A fine 'f300:' id always means that square. */
  excludeFine = false,
): Promise<CellPost[]> {
  const { data, error } = await supabase.rpc('get_cell_posts', {
    _cell: cellId,
    _q: q.trim() || null,
    _category: category,
    _limit: limit,
    _exclude_fine: excludeFine,
  });
  if (error) throw error;
  return (data ?? []) as CellPost[];
}

export type VenuePost = { id: string; thumbnail_url: string; media_type: 'image' | 'video'; like_count: number };

export async function getVenuePosts(venueId: string, limit = 6): Promise<VenuePost[]> {
  const { data, error } = await supabase.rpc('get_venue_posts', { _venue_id: venueId, _limit: limit });
  if (error) throw error;
  return (data ?? []) as VenuePost[];
}

export type AccountHit = {
  id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  follower_count: number;
  is_private: boolean;
  follow_status: 'pending' | 'accepted' | null;
};

export type TagHit = { name: string; usage_count: number; is_following: boolean };
export type TagMeta = { name: string; post_count: number; is_following: boolean };
export type GeoPlace = { label: string; lat: number; lon: number };
export type SearchSettings = { radius_miles: number; center_label: string | null; has_actual_location: boolean };

export const PAGE = 24;
export const ACCOUNTS_PAGE = 20;

// ---- posts (worldwide / local) --------------------------------------------
export async function searchPosts(
  mode: 'worldwide' | 'local',
  q: string,
  offset = 0,
  limit = PAGE,
  category: SearchCategory = null,
): Promise<SearchPost[]> {
  const fn = mode === 'local' ? 'search_posts_local' : 'search_posts';
  const { data, error } = await supabase.rpc(fn, {
    _q: q,
    _limit: limit,
    _offset: offset,
    _category: category,
  });
  if (error) throw error;
  // Thumbnail-only: the results grid never renders full-bleed media or carousels.
  return (await resolveThumbMedia((data ?? []) as DeckCard[])) as SearchPost[];
}

/**
 * #110 follow-up: Local's "Trending near you" — the Local ranking (quality, likes,
 * distance, freshness) over everything within your search radius, nothing typed.
 */
export async function getLocalTrending(limit = 30): Promise<SearchPost[]> {
  const { data, error } = await supabase.rpc('search_posts_local', {
    _q: '',
    _limit: limit,
    _offset: 0,
    _category: null,
    _browse: true,
  });
  if (error) throw error;
  return (await resolveThumbMedia((data ?? []) as DeckCard[])) as SearchPost[];
}

/**
 * A deck fetcher seeded from a search: paginates the same result set the grid
 * showed so tapping a result opens a swipe deck. Returns raw cards (useDeck
 * resolves media). Stateful offset in a closure — build once per (mode,q,tag).
 */
export function makeSearchDeckFetcher(opts: {
  mode: SearchMode;
  q?: string;
  tag?: string;
  start?: number;
  /** The chip that was on in the grid, so the deck pages through the same results. */
  category?: SearchCategory;
}): FetchBatch {
  let offset = Math.max(0, opts.start ?? 0);
  return async () => {
    const fn = opts.tag ? 'search_posts_by_tag' : opts.mode === 'local' ? 'search_posts_local' : 'search_posts';
    const params = opts.tag
      ? { _name: opts.tag, _limit: PAGE, _offset: offset }
      : { _q: opts.q ?? '', _limit: PAGE, _offset: offset, _category: opts.category ?? null };
    const { data, error } = await supabase.rpc(fn, params);
    if (error) throw error;
    offset += PAGE;
    // #85: same place lookup as the home feed, so the place pill shows here too.
    return withLocationLabels((data ?? []) as DeckCard[]);
  };
}

// ---- accounts --------------------------------------------------------------
/** "Recommended for you" on the empty Accounts tab (#34): ranked by overlap between
 *  the tags of posts you liked and the tags they post. Excludes people you follow. */
export async function recommendedAccounts(limit = 10): Promise<AccountHit[]> {
  const { data, error } = await supabase.rpc('recommended_accounts', { _limit: limit });
  if (error) throw error;
  return (data ?? []) as AccountHit[];
}

export async function searchAccounts(q: string, offset = 0, limit = ACCOUNTS_PAGE): Promise<AccountHit[]> {
  const { data, error } = await supabase.rpc('search_accounts', { _q: q, _limit: limit, _offset: offset });
  if (error) throw error;
  return (data ?? []) as AccountHit[];
}

export async function followAccount(id: string, isPrivate: boolean): Promise<'pending' | 'accepted'> {
  const { data: u } = await supabase.auth.getUser();
  const status = isPrivate ? 'pending' : 'accepted';
  const { error } = await supabase.from('follows').insert({ follower_id: u.user!.id, followee_id: id, status });
  if (error && error.code !== '23505') throw error;
  return status;
}
export async function unfollowAccount(id: string): Promise<void> {
  const { data: u } = await supabase.auth.getUser();
  const { error } = await supabase.from('follows').delete().eq('follower_id', u.user!.id).eq('followee_id', id);
  if (error) throw error;
}

// ---- tags ------------------------------------------------------------------
export async function searchTags(q: string, limit = 20): Promise<TagHit[]> {
  const { data, error } = await supabase.rpc('search_tags', { _q: q, _limit: limit });
  if (error) throw error;
  return (data ?? []) as TagHit[];
}
export async function trendingTags(limit = 20): Promise<TagHit[]> {
  const { data, error } = await supabase.rpc('trending_tags', { _limit: limit });
  if (error) throw error;
  return (data ?? []) as TagHit[];
}
export async function getTagMeta(name: string): Promise<TagMeta | null> {
  const { data, error } = await supabase.rpc('get_tag_meta', { _name: name });
  if (error) throw error;
  return ((data ?? [])[0] ?? null) as TagMeta | null;
}
export async function searchPostsByTag(name: string, offset = 0, limit = PAGE): Promise<SearchPost[]> {
  const { data, error } = await supabase.rpc('search_posts_by_tag', { _name: name, _limit: limit, _offset: offset });
  if (error) throw error;
  // Thumbnail-only: the tag grid never renders full-bleed media or carousels.
  return resolveThumbMedia((data ?? []) as DeckCard[]) as Promise<SearchPost[]>;
}
export async function followTag(name: string): Promise<void> {
  const { error } = await supabase.rpc('follow_tag', { _name: name });
  if (error) throw error;
}
export async function unfollowTag(name: string): Promise<void> {
  const { error } = await supabase.rpc('unfollow_tag', { _name: name });
  if (error) throw error;
}

// ---- relocatable search centre --------------------------------------------
export async function getSearchSettings(): Promise<SearchSettings> {
  const { data, error } = await supabase.rpc('get_search_settings');
  if (error) throw error;
  const row = ((data ?? [])[0] ?? { radius_miles: 5, center_label: null, has_actual_location: false }) as SearchSettings;
  return { radius_miles: Number(row.radius_miles ?? 5), center_label: row.center_label ?? null, has_actual_location: !!row.has_actual_location };
}
/**
 * Point Local search at the device's real position (#30). Asks for the iOS location
 * permission on first use; returns false when it's denied or unavailable, so the UI can
 * fall back to "No location set" + a retry button.
 *
 * The coordinate is snapped to ~1 km (2 decimal places) BEFORE it leaves the device:
 * profiles rows are readable by other signed-in users, radius search needs nothing
 * finer, and the column is documented "fuzzed, never exact".
 */
export async function setSearchLocationFromDevice(): Promise<boolean> {
  const coords = await getCurrentCoords();
  if (!coords) return false;
  return saveSearchLocation(coords.lat, coords.lon);
}

/** Save a device position as the search location — snapped to ~1 km first (see above). */
export async function saveSearchLocation(rawLat: number, rawLon: number): Promise<boolean> {
  const lat = Math.round(rawLat * 100) / 100;
  const lon = Math.round(rawLon * 100) / 100;
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) return false;
  const { error } = await supabase
    .from('profiles')
    .update({ search_location: `POINT(${lon} ${lat})` })
    .eq('id', u.user.id);
  if (error) throw error;
  return true;
}

export async function setSearchCenter(lat: number, lon: number, label: string): Promise<void> {
  const { error } = await supabase.rpc('set_search_center', { _lat: lat, _lon: lon, _label: label });
  if (error) throw error;
}
export async function resetSearchCenter(): Promise<void> {
  const { error } = await supabase.rpc('reset_search_center');
  if (error) throw error;
}
export async function setSearchRadius(miles: number): Promise<void> {
  const { error } = await supabase.rpc('set_search_radius', { _miles: miles });
  if (error) throw error;
}

/** Forward place search for relocation — keeps the Places key server-side. */
export async function geocodePlaces(query: string): Promise<GeoPlace[]> {
  const { data, error } = await supabase.functions.invoke('places', { body: { action: 'geocode', query } });
  if (error) throw error;
  return ((data as { places?: GeoPlace[] })?.places ?? []).filter((p) => typeof p.lat === 'number' && typeof p.lon === 'number');
}

// ---- recent searches (local, clearable) -----------------------------------
const RECENT_KEY = 'fame:recent-searches';
const RECENT_MAX = 12;
export type RecentSearch = { term: string; mode: SearchMode };

export async function getRecentSearches(): Promise<RecentSearch[]> {
  try {
    const raw = await AsyncStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as RecentSearch[]) : [];
  } catch {
    return [];
  }
}
export async function addRecentSearch(entry: RecentSearch): Promise<void> {
  const term = entry.term.trim();
  if (!term) return;
  try {
    const list = await getRecentSearches();
    const deduped = [entry, ...list.filter((r) => !(r.term === term && r.mode === entry.mode))].slice(0, RECENT_MAX);
    await AsyncStorage.setItem(RECENT_KEY, JSON.stringify(deduped));
  } catch {
    /* best-effort */
  }
}
export async function clearRecentSearches(): Promise<void> {
  try {
    await AsyncStorage.removeItem(RECENT_KEY);
  } catch {
    /* best-effort */
  }
}

/** Your own interest circles (report 113); null goes back to the team's list. */
export async function saveMyInterests(names: string[] | null): Promise<void> {
  const { error } = await supabase.rpc('set_my_explore_interests', { _names: names });
  if (error) throw error;
}

// ---- #110: interest bubbles on the Search page --------------------------------
export type ExploreInterest = { name: string; post_count: number; thumb: string | null };

/**
 * The interest bubbles (Food, Pets, Travel …): yours if you chose them, else the team's
 * list (platform setting explore_interests), each with one of its best-liked public photos — a different
 * photo per bubble where possible, since one post often carries several of these tags.
 */
export async function getExploreInterests(limit = 10): Promise<ExploreInterest[]> {
  const { data, error } = await supabase.rpc('get_explore_interests', { _limit: limit });
  if (error) throw error;
  const rows = (data ?? []) as { name: string; post_count: number; thumbnail_urls: string[] | null }[];
  const used = new Set<string>();
  const picked = rows.map((r) => {
    const options = r.thumbnail_urls ?? [];
    const path = options.find((t) => !used.has(t)) ?? options[0] ?? null;
    if (path) used.add(path);
    return { name: r.name, post_count: r.post_count, path };
  });
  const signed = await signMediaPaths(picked.map((p) => p.path).filter((p): p is string => !!p));
  return picked.map((p) => ({ name: p.name, post_count: p.post_count, thumb: p.path ? (signed.get(p.path) ?? p.path) : null }));
}
