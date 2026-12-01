import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  LayoutAnimation,
  Linking,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import MapView, { Marker, type Region } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MapFilterSheet } from '@/components/search/map-filter-sheet';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { getVenueBusiness, recordBusinessInsight, type VenueBusiness } from '@/lib/business';
import { notify } from '@/lib/confirm';
import { useConfirmEmail } from '@/lib/confirm-email';
import { decodeCell, getCurrentCoords, hasLocationPermission } from '@/lib/location';
import { mediaSource, signMediaPaths } from '@/lib/media';
import { setPendingPlace } from '@/lib/pending-place';
import {
  filterCount,
  getVenueKinds,
  NO_FILTER,
  placeKind,
  type MapFilter,
  type PlaceKindKey,
} from '@/lib/place-kinds';
import { getPlacePosts, placeHref, venuePartHref } from '@/lib/places';
import {
  getCellPosts,
  getMapPinsInView,
  getMySearchCentre,
  getPlaceSuggestions,
  getVenuePosts,
  recordSponsoredClick,
  type MapBounds,
  type MapPin,
  type PlaceSuggestion,
  type SearchCategory,
  type SponsoredResult,
} from '@/lib/search';

/**
 * Local Map view (brief 7B, reworked for #71/#72/#73): the map browses the SAME
 * result set as the grid — pins respond to the live query and category chip, so
 * searching "dog" never pins a café (#71's inverse). Three pin kinds:
 *   - business venues (claimed places): brand-coloured, named, slightly larger;
 *   - customer-tagged venues (the hidden gems): named, neutral;
 *   - cell clusters: located posts with NO venue, merged into their coarse
 *     ~5km cell — pins only ever at venues or cell centres, never at a person.
 * Tapping any pin opens its photos, so browsing is place-first (Saj's ask).
 *
 * Stage 1 of the places plan (agreed 2026-11-27): a strict pin budget so the
 * map never becomes a wall of pins. At most PIN_BUDGET venue chips per
 * viewport, ranked purely by what users did there (pinScore); everything past
 * the budget folds into "+N" bubbles that zoom in on tap, so nothing matching
 * the search ever disappears — zooming re-allocates the budget to the smaller
 * area (the Apple Photos model). Up to SPONSORED_SLOTS of the budget are
 * reserved for sponsored placements (the existing get_sponsored_results
 * system), always labelled. The grid view stays the uncapped catalogue.
 *
 * Stage 2: at street zoom, real places matching the search (Apple Maps, via
 * the `places` function) fill whatever budget the photo pins leave — at most
 * MAX_SUGGESTED, drawn hollow and grey so photo pins stay the loud ones.
 * Zoomed out they vanish. Tapping one offers "be the first": the next post
 * starts tagged at that place, and once it lands the place becomes a photo
 * pin (the server links suggestions to known venues, so it never shows twice).
 * As content grows it fills the budget and hollow pins stop appearing.
 *
 * Stage 3: posts tagged to a venue can carry the photo's ~300m square (kept by
 * the server only when it's inside the venue). Zoomed right in, a venue whose
 * photos span several squares — a park — shows a count bubble per area, and
 * tapping one opens the photos from that part. Posts with no place tag carry
 * their ~300m square too (kept only if near the area picked), so area pins
 * split into squares as you zoom in and merge back as you zoom out.
 *
 * Extras: zoomed in, the top venue pins carry their best-liked photo (the map
 * reads like a gallery), and a "This week" toggle limits every pin to the
 * last 7 days so a park shows this season.
 */

/** Stage 1 budget: at most this many venue pins in view at once. */
const PIN_BUDGET = 20;
/** Of which at most this many are sponsored placements (server also caps at 2). */
const SPONSORED_SLOTS = 2;
/** Below this latitudeDelta (~4.4km tall viewport) Apple's own POI labels are
 *  hidden, so at street zoom Phixr pins are the only pins. */
const STREET_ZOOM_DELTA = 0.04;
/** Stage 3: below this latitudeDelta (~1.3km tall viewport) big venues split
 *  into ~300m areas. */
const PART_ZOOM_DELTA = 0.012;
/** Photo pins: below this latitudeDelta (~2.2km tall) the best-ranked venue
 *  pins carry their best-liked photo, at most MAX_PHOTO_PINS at once. */
const PHOTO_ZOOM_DELTA = 0.02;
const MAX_PHOTO_PINS = 10;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Stage 2: at most this many hollow "be the first" pins, and only in budget
 *  slots the photo pins leave free. */
const MAX_SUGGESTED = 8;
/** Suggestion viewports snap outward to this grid (degrees), so small pans
 *  reuse the same request — here and in the server's cache. */
const SUGGEST_GRID = 0.005;

/** #82: pins are fetched for the visible area padded by this much on every side, so
 *  small pans reuse the last answer instead of asking again. */
const FETCH_PAD = 0.5;
/** The server returns at most this many pins; a full answer means "zoom in for more",
 *  so a smaller view inside it is always re-asked. */
const PIN_LIMIT = 500;
/** Pause after the map stops moving before asking for its pins. */
const PAN_SETTLE_MS = 350;

/**
 * #83: the view you left the map at, kept across searches (and the map being rebuilt
 * when you clear the box). Only a new search location or radius (`key`) resets it.
 */
let savedView: { key: string; region: Region } | null = null;
function rememberView(key: string, region: Region) {
  savedView = { key, region };
}

const normLon = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;

function padBounds(r: Region, pad: number): MapBounds {
  const halfLat = (r.latitudeDelta / 2) * (1 + 2 * pad);
  const halfLon = (r.longitudeDelta / 2) * (1 + 2 * pad);
  const world = halfLon * 2 >= 360;
  return {
    north: Math.min(85, r.latitude + halfLat),
    south: Math.max(-85, r.latitude - halfLat),
    east: world ? 180 : normLon(r.longitude + halfLon),
    west: world ? -180 : normLon(r.longitude - halfLon),
  };
}

/** Is the whole visible region inside bounds we already fetched? */
function covers(b: MapBounds, r: Region): boolean {
  const inner = padBounds(r, 0);
  if (inner.north > b.north || inner.south < b.south) return false;
  if (b.west === -180 && b.east === 180) return true;
  if (b.west > b.east || inner.west > inner.east) return false; // antimeridian: just re-ask
  return inner.west >= b.west && inner.east <= b.east;
}

/** The view that frames your search radius around your search centre. */
function centreRegion(c: { lat: number; lon: number } | null, miles: number): Region {
  if (!c) return { latitude: 54, longitude: -2.5, latitudeDelta: 9, longitudeDelta: 9 };
  const latDelta = Math.max(0.02, (miles * 1609.34 * 2.2) / 111_320);
  return {
    latitude: c.lat,
    longitude: c.lon,
    latitudeDelta: latDelta,
    longitudeDelta: latDelta / Math.max(Math.cos((c.lat * Math.PI) / 180), 0.2),
  };
}

type VenuePin = MapPin & { lat: number; lon: number };
/** An area pin: a coarse cell, or a ~300m square inside one (Stage 3).
 *  `excludeFine`: a coarse leftover — only posts without a square. */
type CellPin = MapPin & { centre: { lat: number; lon: number }; excludeFine?: boolean };
type AreaCluster = { lat: number; lon: number; points: CellPin[] };

/** Same grid bucketing as clusterVenues, for area pins: zoomed out the
 *  ~300m squares merge into one count bubble; zoomed in they separate. */
function clusterAreas(points: CellPin[], region: Region): AreaCluster[] {
  const cellW = region.longitudeDelta / 9;
  const cellH = region.latitudeDelta / 9;
  const buckets = new Map<string, AreaCluster>();
  for (const p of points) {
    const key = `${Math.round(p.centre.lon / cellW)}:${Math.round(p.centre.lat / cellH)}`;
    const b = buckets.get(key);
    if (b) {
      b.points.push(p);
      b.lat = (b.lat * (b.points.length - 1) + p.centre.lat) / b.points.length;
      b.lon = (b.lon * (b.points.length - 1) + p.centre.lon) / b.points.length;
    } else {
      buckets.set(key, { lat: p.centre.lat, lon: p.centre.lon, points: [p] });
    }
  }
  return [...buckets.values()];
}
type Selected =
  | { kind: 'venue'; pin: VenuePin }
  | { kind: 'cell'; pin: CellPin }
  | { kind: 'suggestion'; place: PlaceSuggestion };

function snapBounds(r: Region): MapBounds {
  const g = SUGGEST_GRID;
  const snap = (n: number, up: boolean) => Number(((up ? Math.ceil(n / g) : Math.floor(n / g)) * g).toFixed(4));
  return {
    north: snap(r.latitude + r.latitudeDelta / 2, true),
    south: snap(r.latitude - r.latitudeDelta / 2, false),
    east: snap(r.longitude + r.longitudeDelta / 2, true),
    west: snap(r.longitude - r.longitudeDelta / 2, false),
  };
}
type CardPost = { id: string; thumbnail_url: string; signed: string };

type Cluster = { lat: number; lon: number; venues: VenuePin[] };

function clusterVenues(venues: VenuePin[], region: Region): Cluster[] {
  // Bucket venues into a ~9-column grid of the visible region: markers in the
  // same bucket merge. At street zoom the buckets are tiny, so pins separate.
  const cellW = region.longitudeDelta / 9;
  const cellH = region.latitudeDelta / 9;
  const buckets = new Map<string, Cluster>();
  for (const v of venues) {
    const key = `${Math.round(v.lon / cellW)}:${Math.round(v.lat / cellH)}`;
    const b = buckets.get(key);
    if (b) {
      b.venues.push(v);
      b.lat = (b.lat * (b.venues.length - 1) + v.lat) / b.venues.length;
      b.lon = (b.lon * (b.venues.length - 1) + v.lon) / b.venues.length;
    } else {
      buckets.set(key, { lat: v.lat, lon: v.lon, venues: [v] });
    }
  }
  return [...buckets.values()];
}

/**
 * Stage 1 ranking — purely user-driven (Saj's sign-off): post volume (damped),
 * bot-cleaned like rate, and how recently anyone posted there. Deliberately NO
 * signal from the venue owner's own app activity — a dormant business whose
 * customers still post and like it keeps earning its pin.
 */
function pinScore(v: VenuePin): number {
  const volume = Math.log1p(v.post_count);
  const quality = v.like_rate ?? 0.5; // neutral prior until anyone swipes
  const ageDays = v.last_post_at
    ? Math.max(0, (Date.now() - Date.parse(v.last_post_at)) / 86_400_000)
    : 365;
  const recency = Math.exp(-ageDays / 30); // fades over ~a month
  return volume * (0.5 + quality) + recency;
}

/** Inside the visible region, with a 20% margin so edge pins don't pop late. */
function inRegion(lat: number, lon: number, r: Region): boolean {
  return (
    Math.abs(lat - r.latitude) <= r.latitudeDelta * 0.6 &&
    Math.abs(lon - r.longitude) <= r.longitudeDelta * 0.6
  );
}

function todayHours(b: VenueBusiness): string | null {
  if (!b.business_hours) return null;
  const key = (['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const)[new Date().getDay()];
  return b.business_hours[key] ?? null;
}

function formatDistance(m: number): string {
  if (m < 1000) {
    const walkMin = Math.max(1, Math.round(m / 80)); // ~80 m/min walking
    return `${walkMin} min walk`;
  }
  return `${(m / 1609.34).toFixed(1)} miles`;
}

export function LocalMap({
  query,
  category,
  sponsored,
  viewKey,
  radiusMiles,
  onLocated,
}: {
  query: string;
  category: SearchCategory;
  /** Passed down from the search screen's single fetch, so map + grid share
   *  one impression count per search. */
  sponsored?: SponsoredResult[];
  /** Changes only when you pick a location, tap "Use my location" or change the radius
   *  (#91: picking the same place again still counts); null until settings load. A
   *  change re-frames the map on your search centre. */
  viewKey: string | null;
  radiusMiles: number;
  /** #91: "find me" also makes where you are the search location (bar, grid, map agree). */
  onLocated?: (coords: { lat: number; lon: number }) => Promise<unknown>;
}) {
  const { ask } = useConfirmEmail();
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapView>(null);
  const [pins, setPins] = useState<MapPin[] | null>(null);
  const [region, setRegion] = useState<Region | null>(() =>
    viewKey && savedView?.key === viewKey ? savedView.region : null,
  );
  // The view key the map is currently framed for.
  const framedKey = useRef<string | null>(viewKey && savedView?.key === viewKey ? viewKey : null);
  const mapMounted = useRef(false);
  const [mapSize, setMapSize] = useState({ w: 0, h: 0 });
  // #81: the blue "you are here" dot — on once location is allowed.
  const [showMe, setShowMe] = useState(false);
  const [locating, setLocating] = useState(false);
  const [loadingPins, setLoadingPins] = useState(false);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [cardPosts, setCardPosts] = useState<CardPost[] | null>(null);
  // Part 13E: the verified claiming business's hours, links and offers.
  const [cardBiz, setCardBiz] = useState<VenueBusiness | null>(null);
  // #111: the card's drag handle pulls it up into a grid of every photo there.
  const [cardExpanded, setCardExpanded] = useState(false);
  const [allPosts, setAllPosts] = useState<CardPost[] | null>(null);
  const loadingAllFor = useRef<string | null>(null);
  /** Every card change goes through here, so a new card always opens folded. */
  const selectCard = (s: Selected | null) => {
    setSelected(s);
    setCardExpanded(false);
    setAllPosts(null);
    loadingAllFor.current = null;
  };
  // Stage 2: suggested places per (search, snapped viewport) — kept for the
  // session so panning back costs nothing.
  const [suggestCache, setSuggestCache] = useState<Record<string, PlaceSuggestion[]>>({});
  const wantsSuggestions = !!(query.trim() || category);
  // "This week": every photo pin limited to the last 7 days.
  const [thisWeek, setThisWeek] = useState(false);
  // Signed URLs for photo pins, by storage path (kept for the session).
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});

  // Report 114: people's photos, businesses, and kinds of place.
  const [filter, setFilter] = useState<MapFilter>(NO_FILTER);
  const [filterOpen, setFilterOpen] = useState(false);
  const [venueKinds, setVenueKinds] = useState<Map<string, PlaceKindKey>>(new Map());
  const byKind = filter.kinds.length > 0;

  const allVenuePins = useMemo(
    () => (pins ?? []).filter((p): p is VenuePin => p.kind === 'venue' && p.lat != null && p.lon != null),
    [pins],
  );
  // What kind each place is, looked up only while a kind is chosen.
  useEffect(() => {
    if (!byKind) return;
    const missing = allVenuePins.map((v) => v.id).filter((id) => !venueKinds.has(id));
    if (missing.length === 0) return;
    let alive = true;
    void getVenueKinds(missing)
      .then((found) => {
        if (!alive) return;
        setVenueKinds((cur) => {
          const next = new Map(cur);
          for (const id of missing) next.set(id, found.get(id) ?? 'other');
          return next;
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [byKind, allVenuePins, venueKinds]);

  const venuePins = useMemo(
    () =>
      allVenuePins.filter((v) => {
        if (v.is_business ? !filter.businesses : !filter.photos) return false;
        if (filter.kinds.length === 0) return true;
        const kind = venueKinds.get(v.id);
        return !!kind && filter.kinds.includes(kind);
      }),
    [allVenuePins, filter, venueKinds],
  );
  const cellPins = useMemo(
    () =>
      (filter.photos && !byKind ? (pins ?? []) : [])
        .map((p) => (p.kind === 'cell' && p.cell ? { ...p, centre: decodeCell(p.cell) } : null))
        .filter((p): p is CellPin => !!p && !!p.centre),
    [pins, filter.photos, byKind],
  );
  // Stage 3: each venue's matching posts by ~300m fine cell.
  const partsByVenue = useMemo(() => {
    const m = new Map<string, CellPin[]>();
    for (const p of pins ?? []) {
      if (p.kind !== 'venue_part' || !p.cell) continue;
      const centre = decodeCell(p.cell);
      if (!centre) continue;
      m.set(p.id, [...(m.get(p.id) ?? []), { ...p, centre }]);
    }
    return m;
  }, [pins]);

  // Frame the map on your search centre + radius: on first open, and whenever you pick
  // another place, go back to your location or change the radius. Never on a new
  // search (#83) — the map stays where you left it.
  useEffect(() => {
    if (!viewKey || framedKey.current === viewKey) return;
    let alive = true;
    void getMySearchCentre().then((c) => {
      if (!alive) return;
      framedKey.current = viewKey;
      const r = centreRegion(c, radiusMiles);
      if (mapMounted.current) {
        mapRef.current?.animateToRegion(r, 350);
        // Programmatic moves aren't reported back (see moveTo) — record it ourselves.
        // A late stale report can't undo this: those re-read the real view (syncRegion).
        setTimeout(() => {
          if (!alive) return;
          setRegion(r);
          rememberView(viewKey, r);
        }, 400);
      } else {
        setRegion(r);
      }
    });
    return () => {
      alive = false;
    };
  }, [viewKey, radiusMiles]);

  useEffect(() => {
    void hasLocationPermission().then((ok) => ok && setShowMe(true));
  }, []);

  // #82: pins for the area the map is SHOWING, anywhere in the world. Asked again a
  // moment after the map stops, unless the last answer already covers the view.
  const filters = `${query.trim().toLowerCase()}|${category ?? ''}|${thisWeek}`;
  const fetched = useRef<{ filters: string; bounds: MapBounds; full: boolean } | null>(null);
  const reqId = useRef(0);
  useEffect(() => {
    if (!region) return;
    const last = fetched.current;
    const sameFilters = last?.filters === filters;
    if (last && sameFilters && !last.full && covers(last.bounds, region)) return;
    const t = setTimeout(
      () => {
        const id = ++reqId.current;
        const bounds = padBounds(region, FETCH_PAD);
        const since = thisWeek ? new Date(Date.now() - WEEK_MS).toISOString() : null;
        setLoadingPins(true);
        getMapPinsInView(bounds, query, category, since)
          .then((ps) => {
            if (id !== reqId.current) return;
            if (!sameFilters) selectCard(null); // a new search invalidates the open card
            fetched.current = { filters, bounds, full: ps.length >= PIN_LIMIT };
            setPins(ps);
          })
          .catch(() => {
            if (id === reqId.current) setPins((cur) => cur ?? []);
          })
          .finally(() => {
            if (id === reqId.current) setLoadingPins(false);
          });
      },
      sameFilters ? PAN_SETTLE_MS : 0,
    );
    return () => clearTimeout(t);
  }, [region, filters, query, category, thisWeek]);

  const commitRegion = (r: Region) => {
    setRegion(r);
    if (viewKey) rememberView(viewKey, r);
  };
  /**
   * #91: during a move the map can send a late, stale "settled at" report for where it
   * WAS — which overwrote the new view, so picking Manchester left the pins (and the
   * remembered view) on the old spot. So every report re-reads where the map really is
   * now; the payload is only a fallback.
   */
  const syncRegion = (fallback?: Region) => {
    const map = mapRef.current;
    if (!map) {
      if (fallback) commitRegion(fallback);
      return;
    }
    map
      .getMapBoundaries()
      .then(({ northEast: ne, southWest: sw }) => {
        const latitudeDelta = ne.latitude - sw.latitude;
        let longitudeDelta = ne.longitude - sw.longitude;
        if (longitudeDelta <= 0) longitudeDelta += 360; // spans the antimeridian
        if (!(latitudeDelta > 0)) throw new Error('empty bounds');
        commitRegion({
          latitude: sw.latitude + latitudeDelta / 2,
          longitude: normLon(sw.longitude + longitudeDelta / 2),
          latitudeDelta,
          longitudeDelta,
        });
      })
      .catch(() => fallback && commitRegion(fallback));
  };
  const onRegionChangeComplete = (r: Region) => syncRegion(r);

  // The map doesn't report where it ended up after a move WE make (animateToRegion),
  // only after a finger drag — so report it ourselves once the animation is done, or
  // the pins and the remembered view (#83) stay on the old spot.
  const moveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moveTo = (r: Region, ms: number) => {
    mapRef.current?.animateToRegion(r, ms);
    if (moveTimer.current) clearTimeout(moveTimer.current);
    moveTimer.current = setTimeout(() => syncRegion(r), ms + 50);
  };
  useEffect(() => () => {
    if (moveTimer.current) clearTimeout(moveTimer.current);
  }, []);

  // #81: jump to where the phone is (asks for location the first time).
  const findMe = async () => {
    if (locating) return;
    setLocating(true);
    const c = await getCurrentCoords();
    setLocating(false);
    if (!c) {
      notify('Location is off', 'Allow Phixr to use your location in Settings to jump to where you are.');
      return;
    }
    setShowMe(true);
    moveTo({ latitude: c.lat, longitude: c.lon, latitudeDelta: 0.02, longitudeDelta: 0.02 }, 400);
    // The search location becomes "My location" too (#91). That doesn't change
    // `viewKey` (only an explicit pick does), so the map stays zoomed in on you.
    await onLocated?.(c).catch(() => {});
  };

  // Stage 2: fetch suggested places for the settled street-zoom viewport.
  const suggestKey = useMemo(() => {
    if (!region || !wantsSuggestions || region.latitudeDelta >= STREET_ZOOM_DELTA) return null;
    const b = snapBounds(region);
    return { key: `${query.trim().toLowerCase()}|${category ?? ''}|${b.north},${b.east},${b.south},${b.west}`, bounds: b };
  }, [region, wantsSuggestions, query, category]);

  useEffect(() => {
    if (!suggestKey || suggestCache[suggestKey.key]) return;
    const { key, bounds } = suggestKey;
    const t = setTimeout(() => {
      void getPlaceSuggestions(query, category, bounds)
        .then((places) => setSuggestCache((c) => ({ ...c, [key]: places })))
        .catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [suggestKey, suggestCache, query, category]);

  const suggestions = useMemo(
    () =>
      suggestKey && filter.businesses
        ? (suggestCache[suggestKey.key] ?? []).filter(
            (p) => filter.kinds.length === 0 || filter.kinds.includes(placeKind(p.category)),
          )
        : [],
    [suggestKey, suggestCache, filter],
  );

  const openVenue = async (pin: VenuePin) => {
    selectCard({ kind: 'venue', pin });
    setCardPosts(null);
    setCardBiz(null);
    void getVenueBusiness(pin.id)
      .then((b) => {
        setCardBiz(b);
        if (b) {
          if (b.offers.length > 0) recordBusinessInsight(b.business_id, 'offer_view');
          if (b.business_hours) recordBusinessInsight(b.business_id, 'hours_view');
        }
      })
      .catch(() => {});
    try {
      const posts = await getVenuePosts(pin.id);
      const signed = await signMediaPaths(posts.map((p) => p.thumbnail_url));
      setCardPosts(posts.map((p) => ({ ...p, signed: signed.get(p.thumbnail_url) ?? p.thumbnail_url })));
    } catch {
      setCardPosts([]);
    }
  };

  const openCell = async (pin: CellPin) => {
    selectCard({ kind: 'cell', pin });
    setCardPosts(null);
    setCardBiz(null);
    try {
      const posts = await getCellPosts(pin.id, query, category, 12, !!pin.excludeFine);
      const signed = await signMediaPaths(posts.map((p) => p.thumbnail_url));
      setCardPosts(posts.map((p) => ({ ...p, signed: signed.get(p.thumbnail_url) ?? p.thumbnail_url })));
    } catch {
      setCardPosts([]);
    }
  };

  // #111: unfold the card into every photo from the place (public only — the same
  // RPCs as the place page), or fold it back. Loaded once per open card.
  const setExpanded = (next: boolean) => {
    if (!selected || selected.kind === 'suggestion') return;
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setCardExpanded(next);
    if (!next || allPosts !== null) return;
    const sel = selected;
    const key = `${sel.kind}:${sel.pin.id}`;
    if (loadingAllFor.current === key) return;
    loadingAllFor.current = key;
    void (async () => {
      try {
        const rows =
          sel.kind === 'venue'
            ? await getPlacePosts({ venueId: sel.pin.id }, 200)
            : await getCellPosts(sel.pin.id, query, category, 60, !!sel.pin.excludeFine);
        const signed = await signMediaPaths(rows.map((p) => p.thumbnail_url));
        if (loadingAllFor.current !== key) return;
        setAllPosts(rows.map((p) => ({ ...p, signed: signed.get(p.thumbnail_url) ?? p.thumbnail_url })));
      } catch {
        if (loadingAllFor.current === key) setAllPosts([]);
      } finally {
        if (loadingAllFor.current === key) loadingAllFor.current = null;
      }
    })();
  };

  // Card is inset 12 each side with 14 padding; three columns, 4pt gaps.
  const gridCellW = Math.max(60, Math.floor((mapSize.w - 24 - 28 - 8) / 3));

  // Drag the handle (or the card's header) up to unfold, down to fold; dragging a
  // folded card down closes it. Taps on the header's buttons still work.
  const openPlacePage = (pin: VenuePin) =>
    router.push({
      pathname: '/place',
      params: {
        venue: pin.id,
        label: pin.name ?? 'This place',
        ...(pin.like_rate != null ? { liked: String(Math.round(pin.like_rate * 100)) } : {}),
        ...(pin.distance_m != null ? { dist: formatDistance(pin.distance_m) } : {}),
      },
    });

  // The handlers only run on a gesture, never during render, so the ref they touch
  // (via setExpanded / selectCard) isn't read while rendering.
  // eslint-disable-next-line react-hooks/refs
  const cardPan = PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderRelease: (_e, g) => {
      if (g.dy < -24) setExpanded(true);
      else if (g.dy > 24) {
        if (cardExpanded) setExpanded(false);
        else selectCard(null);
      }
    },
  });

  // Sponsored placements (max SPONSORED_SLOTS): the only guaranteed pins,
  // always labelled. Where the venue also has an organic pin we reuse it (its
  // post count and like rate are real); otherwise we build a bare pin from the
  // venue's public coordinates.
  const sponsoredPins = useMemo<{ sp: SponsoredResult; pin: VenuePin }[]>(
    () =>
      (sponsored ?? [])
        // Hiding businesses hides the paid ones too.
        .filter((sp) => filter.businesses && sp.venue_lat != null && sp.venue_lon != null)
        .filter((sp) => filter.kinds.length === 0 || filter.kinds.includes(placeKind(sp.venue_category)))
        .slice(0, SPONSORED_SLOTS)
        .map((sp) => ({
          sp,
          pin:
            venuePins.find((v) => v.id === sp.venue_id) ??
            ({
              kind: 'venue',
              id: sp.venue_id,
              name: sp.venue_name,
              category_group: null,
              lat: sp.venue_lat!,
              lon: sp.venue_lon!,
              post_count: 0,
              is_business: true,
              like_rate: null,
              distance_m: sp.distance_m,
              cell: null,
              last_post_at: null,
            } satisfies VenuePin),
        })),
    [sponsored, venuePins, filter],
  );
  const sponsoredIds = useMemo(() => new Set(sponsoredPins.map((s) => s.pin.id)), [sponsoredPins]);

  // Stage 1 budget: rank the organic venues visible right now and keep the
  // top of the list; the rest fold into "+N" bubbles below. Re-runs on every
  // pan/zoom, so zooming in re-allocates the budget to the smaller area.
  const { budgeted, overflow, freeSlots } = useMemo(() => {
    if (!region) return { budgeted: [] as VenuePin[], overflow: [] as VenuePin[], freeSlots: 0 };
    const visible = venuePins.filter((v) => !sponsoredIds.has(v.id) && inRegion(v.lat, v.lon, region));
    const scored = [...visible].sort((a, b) => pinScore(b) - pinScore(a) || a.id.localeCompare(b.id));
    const sponsoredVisible = sponsoredPins.filter((s) => inRegion(s.pin.lat, s.pin.lon, region)).length;
    const slots = Math.max(0, PIN_BUDGET - sponsoredVisible);
    return {
      budgeted: scored.slice(0, slots),
      overflow: scored.slice(slots),
      freeSlots: Math.max(0, slots - scored.length),
    };
  }, [venuePins, sponsoredPins, sponsoredIds, region]);

  const openSuggestion = (place: PlaceSuggestion) => {
    selectCard({ kind: 'suggestion', place });
    setCardPosts(null);
    setCardBiz(null);
  };

  const beTheFirst = (place: PlaceSuggestion) => {
    if (ask()) return;
    setPendingPlace({
      name: place.name,
      lat: place.lat,
      lon: place.lon,
      ref: { provider: place.provider, provider_place_id: place.provider_place_id },
    });
    router.push('/camera');
  };

  const clusters = useMemo(
    () => (region ? clusterVenues(budgeted, region) : []),
    [budgeted, region],
  );

  // Photo pins: zoomed in, the best-ranked single venue pins (budget order)
  // show their best-liked photo — venue id → thumbnail storage path.
  const photoPins = useMemo(() => {
    const out = new Map<string, string>();
    if (!region || region.latitudeDelta >= PHOTO_ZOOM_DELTA) return out;
    const singles = new Set(clusters.filter((c) => c.venues.length === 1).map((c) => c.venues[0].id));
    for (const v of budgeted) {
      if (out.size >= MAX_PHOTO_PINS) break;
      if (singles.has(v.id) && v.thumb_path) out.set(v.id, v.thumb_path);
    }
    return out;
  }, [region, clusters, budgeted]);

  useEffect(() => {
    const missing = [...new Set(photoPins.values())].filter((p) => !thumbUrls[p]);
    if (missing.length === 0) return;
    void signMediaPaths(missing)
      .then((signed) =>
        setThumbUrls((cur) => {
          const next = { ...cur };
          for (const p of missing) {
            const url = signed.get(p);
            if (url) next[p] = url;
          }
          return next;
        }),
      )
      .catch(() => {});
  }, [photoPins, thumbUrls]);

  const photoUri = (v: VenuePin): string | undefined => {
    const path = photoPins.get(v.id);
    return path ? thumbUrls[path] : undefined;
  };

  // Stage 2: hollow pins take only the slots photo and sponsored pins leave,
  // never a place already on the map as a photo pin. Places Phixr already
  // has photos of (that just don't match this search) go first.
  // #88: a grey pin that would sit on a photo pin (or on another grey pin) is left
  // out at this zoom — it was covering Aunty Ji's and catching the tap. Zooming in
  // spreads them apart and it comes back.
  const hollowPins = useMemo(() => {
    if (!region || region.latitudeDelta >= STREET_ZOOM_DELTA) return [];
    const onMap = new Set([...venuePins.map((v) => v.id), ...sponsoredIds]);
    const ptLat = mapSize.h > 0 ? mapSize.h / region.latitudeDelta : 0;
    const ptLon = mapSize.w > 0 ? mapSize.w / region.longitudeDelta : 0;
    const near = (a: { lat: number; lon: number }, b: { lat: number; lon: number }, dx: number, dy: number) =>
      Math.abs((a.lon - b.lon) * ptLon) < dx && Math.abs((a.lat - b.lat) * ptLat) < dy;
    const solid = [
      ...clusters.map((c) => ({ lat: c.lat, lon: c.lon, tall: c.venues.length === 1 && photoPins.has(c.venues[0].id) })),
      ...sponsoredPins.map((sp) => ({ lat: sp.pin.lat, lon: sp.pin.lon, tall: false })),
    ];
    const kept: PlaceSuggestion[] = [];
    const ranked = suggestions
      .filter((s) => !(s.venue_id && onMap.has(s.venue_id)) && inRegion(s.lat, s.lon, region))
      .map((s, i) => ({ s, i }))
      .sort((a, b) => b.s.post_count - a.s.post_count || a.i - b.i)
      .map(({ s }) => s);
    for (const s of ranked) {
      if (kept.length >= Math.min(MAX_SUGGESTED, freeSlots)) break;
      if (solid.some((p) => near(s, p, 130, p.tall ? 80 : 40))) continue;
      if (kept.some((k) => near(s, k, 110, 28))) continue;
      kept.push(s);
    }
    return kept;
  }, [suggestions, venuePins, sponsoredIds, sponsoredPins, region, freeSlots, clusters, photoPins, mapSize]);

  // Stage 3: zoomed right in, a budgeted venue whose photos span 2+ areas
  // (a park) also shows a small count bubble per ~300m area, so you can see
  // which part of it people photographed. Parts ride on their venue's budget
  // slot; a restaurant's photos share one square, so it never splits.
  const partPins = useMemo(() => {
    if (!region || region.latitudeDelta >= PART_ZOOM_DELTA) return [];
    const onMap = new Set(clusters.filter((c) => c.venues.length === 1).map((c) => c.venues[0].id));
    return [...partsByVenue.entries()]
      .filter(([id, parts]) => onMap.has(id) && parts.length >= 2)
      .flatMap(([, parts]) => parts.filter((p) => inRegion(p.centre.lat, p.centre.lon, region)));
  }, [region, clusters, partsByVenue]);
  const overflowClusters = useMemo(
    () => (region ? clusterVenues(overflow, region) : []),
    [overflow, region],
  );

  // Stage 3: untagged posts with a ~300m square show at their square; the
  // rest of each coarse cell stays at its centre as a leftover pin. Grid
  // clustering then merges nearby ones by zoom.
  const areaPoints = useMemo(() => {
    const parts = new Map<string, CellPin[]>();
    for (const p of pins ?? []) {
      if (p.kind !== 'cell_part' || !p.cell) continue;
      const centre = decodeCell(p.cell);
      if (!centre) continue;
      parts.set(p.id, [...(parts.get(p.id) ?? []), { ...p, id: p.cell, centre }]);
    }
    return cellPins.flatMap((c) => {
      const ps = parts.get(c.id) ?? [];
      const leftover = c.post_count - ps.reduce((n, p) => n + p.post_count, 0);
      const rest = leftover > 0 ? [{ ...c, post_count: leftover, excludeFine: ps.length > 0 }] : [];
      return [...rest, ...ps];
    });
  }, [pins, cellPins]);
  const areaClusters = useMemo(
    () => (region ? clusterAreas(areaPoints, region) : []),
    [areaPoints, region],
  );

  const zoomInto = (c: { lat: number; lon: number }) =>
    moveTo(
      {
        latitude: c.lat,
        longitude: c.lon,
        latitudeDelta: (region?.latitudeDelta ?? 0.1) / 3,
        longitudeDelta: (region?.longitudeDelta ?? 0.1) / 3,
      },
      250,
    );

  const directions = (pin: { lat: number; lon: number; name: string | null }) => {
    const url = Platform.select({
      ios: `http://maps.apple.com/?daddr=${pin.lat},${pin.lon}&q=${encodeURIComponent(pin.name ?? '')}`,
      default: `https://www.google.com/maps/dir/?api=1&destination=${pin.lat},${pin.lon}`,
    });
    void Linking.openURL(url!);
  };

  if (!region) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={theme.textSecondary} />
      </View>
    );
  }
  const noPhotoPins = pins !== null && venuePins.length === 0 && cellPins.length === 0;

  return (
    <View
      style={styles.fill}
      onLayout={(e) => setMapSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      <MapView
        ref={(m) => {
          mapRef.current = m;
          mapMounted.current = !!m;
        }}
        style={styles.fill}
        initialRegion={region}
        onRegionChangeComplete={onRegionChangeComplete}
        showsUserLocation={showMe}
        showsMyLocationButton={false}
        // Stage 1: at street zoom Apple's own POI labels disappear, so Phixr
        // pins are the only pins on the map.
        showsPointsOfInterests={(region?.latitudeDelta ?? 1) >= STREET_ZOOM_DELTA}
        toolbarEnabled={false}>
        {/* Stage 3: areas of a big venue, under its name chip. Tapping opens
            just the photos from that part. */}
        {partPins.map((p) => (
          <Marker
            key={`pt-${p.id}-${p.cell}`}
            zIndex={Z.part}
            coordinate={{ latitude: p.centre.lat, longitude: p.centre.lon }}
            onPress={() => router.push(venuePartHref(p.id, p.cell!, `${p.name ?? 'This place'} · this area`))}>
            <View style={[styles.partPin, { backgroundColor: p.is_business ? BRAND.accent : PIN_DARK }]}>
              <ThemedText type="smallBold" style={styles.partText}>
                {p.post_count}
              </ThemedText>
            </View>
          </Marker>
        ))}
        {/* Stage 2: real places with no matching photos yet — hollow, grey,
            and drawn first so photo pins always sit on top. */}
        {hollowPins.map((s) => (
          <Marker
            key={`sg-${s.provider_place_id}`}
            zIndex={Z.hollow}
            coordinate={{ latitude: s.lat, longitude: s.lon }}
            onPress={() => openSuggestion(s)}>
            <View style={styles.pinCol}>
              <View style={styles.hollowPin}>
                <Ionicons name="location-outline" size={11} color={HOLLOW_INK} />
                <ThemedText type="small" style={styles.hollowText} numberOfLines={1}>
                  {s.name}
                </ThemedText>
              </View>
              <View style={[styles.pinStem, { backgroundColor: HOLLOW_LINE }]} />
            </View>
          </Marker>
        ))}
        {clusters.map((c, i) =>
          c.venues.length > 1 ? (
            <Marker
              key={`c-${i}-${c.venues.length}`}
              zIndex={Z.venue}
              coordinate={{ latitude: c.lat, longitude: c.lon }}
              onPress={() => zoomInto(c)}>
              <View style={styles.mergePin}>
                <ThemedText type="smallBold" style={styles.pinText}>
                  {c.venues.length}
                </ThemedText>
              </View>
            </Marker>
          ) : (
            // #72: named pins; a claimed business reads bolder than a
            // customer-tagged place, so the two are tellable at a glance.
            <Marker
              key={c.venues[0].id}
              zIndex={photoUri(c.venues[0]) ? Z.photo : Z.venue}
              coordinate={{ latitude: c.venues[0].lat, longitude: c.venues[0].lon }}
              onPress={() => void openVenue(c.venues[0])}>
              <View style={styles.pinCol}>
                {photoUri(c.venues[0]) ? (
                  <Image
                    source={mediaSource(photoUri(c.venues[0]))}
                    style={[styles.photoPin, { borderColor: c.venues[0].is_business ? BRAND.accent : '#fff' }]}
                    contentFit="cover"
                    accessibilityIgnoresInvertColors
                  />
                ) : null}
                <View style={[styles.venuePin, c.venues[0].is_business ? styles.bizPin : styles.gemPin]}>
                  <Ionicons
                    name={c.venues[0].is_business ? 'storefront' : 'location'}
                    size={c.venues[0].is_business ? 14 : 12}
                    color="#fff"
                  />
                  <ThemedText
                    type={c.venues[0].is_business ? 'smallBold' : 'small'}
                    style={styles.pinText}
                    numberOfLines={1}>
                    {c.venues[0].name ?? 'Tagged spot'}
                    {c.venues[0].post_count > 0 ? ` · ${c.venues[0].post_count}` : ''}
                  </ThemedText>
                </View>
                <View style={[styles.pinStem, { backgroundColor: c.venues[0].is_business ? BRAND.accent : PIN_DARK }]} />
              </View>
            </Marker>
          ),
        )}
        {/* Stage 1 overflow: venues past the budget, folded into "+N" bubbles
            that zoom in on tap — nothing matching the search disappears. */}
        {overflowClusters.map((c, i) => (
          <Marker
            key={`of-${i}-${c.venues.length}`}
            zIndex={Z.overflow}
            coordinate={{ latitude: c.lat, longitude: c.lon }}
            onPress={() => zoomInto(c)}>
            <View style={styles.overflowPin}>
              <ThemedText type="smallBold" style={styles.pinText}>
                +{c.venues.length}
              </ThemedText>
            </View>
          </Marker>
        ))}
        {/* Sponsored placements: guaranteed, and always labelled. */}
        {sponsoredPins.map(({ sp, pin }) => (
          <Marker
            key={`sp-${sp.id}`}
            zIndex={Z.sponsored}
            coordinate={{ latitude: pin.lat, longitude: pin.lon }}
            onPress={() => {
              recordSponsoredClick(sp.id);
              void openVenue(pin);
            }}>
            <View style={styles.pinCol}>
              <View style={[styles.venuePin, styles.bizPin]}>
                <Ionicons name="storefront" size={14} color="#fff" />
                <ThemedText type="smallBold" style={styles.pinText} numberOfLines={1}>
                  {pin.name}
                </ThemedText>
                <View style={styles.adChip}>
                  <ThemedText style={styles.adChipText}>Sponsored</ThemedText>
                </View>
              </View>
              <View style={[styles.pinStem, { backgroundColor: BRAND.accent }]} />
            </View>
          </Marker>
        ))}
        {areaClusters.map((c, i) =>
          c.points.length > 1 ? (
            <Marker
              key={`ac-${i}-${c.points.length}`}
              zIndex={Z.area}
              coordinate={{ latitude: c.lat, longitude: c.lon }}
              onPress={() => zoomInto(c)}>
              <View style={styles.cellPin}>
                <ThemedText type="smallBold" style={styles.pinText}>
                  {c.points.reduce((n, p) => n + p.post_count, 0)}
                </ThemedText>
              </View>
            </Marker>
          ) : (
            <Marker
              key={`a-${c.points[0].id}-${c.points[0].excludeFine ? 'rest' : 'all'}`}
              zIndex={Z.area}
              coordinate={{ latitude: c.points[0].centre.lat, longitude: c.points[0].centre.lon }}
              onPress={() => void openCell(c.points[0])}>
              <View style={styles.cellPin}>
                <ThemedText type="smallBold" style={styles.pinText}>
                  {c.points[0].post_count}
                </ThemedText>
              </View>
            </Marker>
          ),
        )}
      </MapView>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Only photos from this week"
        accessibilityState={{ selected: thisWeek }}
        hitSlop={8}
        onPress={() => setThisWeek((w) => !w)}
        style={[
          styles.weekChip,
          thisWeek
            ? { backgroundColor: BRAND.accent, borderColor: BRAND.accent }
            : { backgroundColor: theme.background, borderColor: theme.border },
        ]}>
        <Ionicons name="calendar-outline" size={14} color={thisWeek ? '#fff' : theme.text} />
        <ThemedText type="smallBold" style={{ color: thisWeek ? '#fff' : theme.text }}>
          This week
        </ThemedText>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={filterCount(filter) > 0 ? `Filter, ${filterCount(filter)} on` : 'Filter'}
        hitSlop={6}
        onPress={() => {
          selectCard(null);
          setFilterOpen(true);
        }}
        style={[
          styles.weekChip,
          styles.filterChip,
          filterCount(filter) > 0
            ? { backgroundColor: BRAND.accent, borderColor: BRAND.accent }
            : { backgroundColor: theme.background, borderColor: theme.border },
        ]}>
        <Ionicons name="options-outline" size={14} color={filterCount(filter) > 0 ? '#fff' : theme.text} />
        <ThemedText type="smallBold" style={{ color: filterCount(filter) > 0 ? '#fff' : theme.text }}>
          {filterCount(filter) > 0 ? `Filter · ${filterCount(filter)}` : 'Filter'}
        </ThemedText>
      </Pressable>
      <MapFilterSheet
        visible={filterOpen}
        filter={filter}
        onChange={setFilter}
        onClose={() => setFilterOpen(false)}
      />

      {loadingPins ? (
        <View style={[styles.loadingChip, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <ActivityIndicator size="small" color={theme.textSecondary} />
        </View>
      ) : null}

      {/* #81: back to where you are, like Google Maps. Hidden under an open card. */}
      {!selected ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Show my location"
          hitSlop={6}
          onPress={() => void findMe()}
          style={({ pressed }) => [
            styles.findMe,
            { bottom: 16 + insets.bottom },
            { backgroundColor: theme.background, borderColor: theme.border },
            pressed && { opacity: 0.8 },
          ]}>
          {locating ? (
            <ActivityIndicator size="small" color={BRAND.accent} />
          ) : (
            <Ionicons name="navigate" size={20} color={BRAND.accent} />
          )}
        </Pressable>
      ) : null}

      {noPhotoPins && !selected ? (
        <View style={[styles.hint, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.centerText}>
            {filterCount(filter) > 0
              ? 'Nothing here matches your filter.'
              : thisWeek
              ? 'Nothing posted here this week — turn off This week to see everything.'
              : !wantsSuggestions
                ? // #90: browsing with nothing typed — no grey suggestions in this case.
                  'No photos here yet — move the map, or be the first to post one.'
                : region && region.latitudeDelta < STREET_ZOOM_DELTA
                  ? 'No photos match yet — these are places nearby. Be the first to post one.'
                  : 'No photos match yet — zoom in to see places nearby.'}
          </ThemedText>
        </View>
      ) : null}

      {/* Stage 2: a suggested place — "be the first", or its photos when Phixr
          has some that just don't match this search. */}
      {selected?.kind === 'suggestion' ? (
        <View style={[styles.card, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <View style={styles.cardHead}>
            <View style={styles.cardTitle}>
              <ThemedText type="subtitle" numberOfLines={1} style={styles.cardName}>
                {selected.place.name}
              </ThemedText>
              {selected.place.address ? (
                <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                  {selected.place.address}
                </ThemedText>
              ) : null}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close place card" hitSlop={8} onPress={() => selectCard(null)}>
              <Ionicons name="close" size={22} color={theme.textSecondary} />
            </Pressable>
          </View>
          <ThemedText type="small">
            {selected.place.venue_id && selected.place.post_count > 0
              ? `${selected.place.post_count} photo${selected.place.post_count === 1 ? '' : 's'} here, none matching this search.`
              : 'No photos here yet — be the first to post one.'}
          </ThemedText>
          <View style={styles.actionRow}>
            <View style={styles.actionBtn}>
              {selected.place.venue_id && selected.place.post_count > 0 ? (
                <Button
                  title="See photos"
                  onPress={() =>
                    router.push(
                      placeHref({ label: selected.place.name, venueId: selected.place.venue_id, cell: null, isBusiness: false }),
                    )
                  }
                />
              ) : (
                <Button title="Post a photo here" onPress={() => beTheFirst(selected.place)} />
              )}
            </View>
            <View style={styles.actionBtn}>
              <Button title="Directions" variant="secondary" onPress={() => directions(selected.place)} />
            </View>
          </View>
        </View>
      ) : null}

      {/* Place / area card */}
      {selected && selected.kind !== 'suggestion' ? (
        <View
          style={[
            styles.card,
            styles.placeCard,
            cardExpanded && styles.cardExpanded,
            { backgroundColor: theme.background, borderColor: theme.border },
          ]}>
          <View {...cardPan.panHandlers} style={styles.cardDragZone}>
          <Pressable
            onPress={() => setExpanded(!cardExpanded)}
            hitSlop={{ top: 8, bottom: 4, left: 40, right: 40 }}
            accessibilityRole="button"
            accessibilityLabel={cardExpanded ? 'Show fewer photos' : 'Show all photos from here'}
            style={styles.dragHandleWrap}>
            <View style={[styles.dragHandle, { backgroundColor: theme.textSecondary }]} />
          </Pressable>
          <View style={styles.cardHead}>
            <View style={styles.cardTitle}>
              <View style={styles.cardTitleRow}>
                <Pressable
                  disabled={selected.kind !== 'venue'}
                  onPress={() => selected.kind === 'venue' && openPlacePage(selected.pin)}
                  accessibilityRole={selected.kind === 'venue' ? 'link' : undefined}
                  style={styles.cardNamePress}>
                  <ThemedText type="subtitle" numberOfLines={1} style={styles.cardName}>
                    {selected.kind === 'venue' ? selected.pin.name : (selected.pin.name ?? 'This area')}
                  </ThemedText>
                  {selected.kind === 'venue' ? (
                    <Ionicons name="chevron-forward" size={16} color={theme.textSecondary} />
                  ) : null}
                </Pressable>
                {selected.kind === 'venue' && selected.pin.is_business ? (
                  <View style={styles.bizBadge}>
                    <ThemedText type="small" style={styles.bizBadgeText}>
                      BUSINESS
                    </ThemedText>
                  </View>
                ) : null}
                {selected.kind === 'venue' && sponsoredIds.has(selected.pin.id) ? (
                  <View style={styles.bizBadge}>
                    <ThemedText type="small" style={styles.bizBadgeText}>
                      SPONSORED
                    </ThemedText>
                  </View>
                ) : null}
              </View>
              <ThemedText type="small" themeColor="textSecondary">
                {selected.kind === 'venue'
                  ? [
                      selected.pin.category_group && selected.pin.category_group !== 'other'
                        ? selected.pin.category_group
                        : null,
                      selected.pin.distance_m != null ? formatDistance(selected.pin.distance_m) : null,
                      selected.pin.like_rate != null
                        ? `${Math.round(selected.pin.like_rate * 100)}% liked`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : `${selected.pin.post_count} picture${selected.pin.post_count === 1 ? '' : 's'} around here`}
              </ThemedText>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close place card" hitSlop={8} onPress={() => selectCard(null)}>
              <Ionicons name="close" size={22} color={theme.textSecondary} />
            </Pressable>
          </View>
          </View>
          {cardBiz ? (
            <View style={styles.bizBlock}>
              {todayHours(cardBiz) ? (
                <ThemedText type="small" themeColor="textSecondary">
                  Open today {todayHours(cardBiz)}
                </ThemedText>
              ) : null}
              {cardBiz.offers.slice(0, 2).map((o) => (
                <Pressable
                  key={o.id}
                  accessibilityRole="button"
                  onPress={() => {
                    recordBusinessInsight(cardBiz.business_id, 'offer_click');
                    router.push(`/u/${cardBiz.handle}`);
                  }}
                  style={[styles.offerPill, { borderColor: BRAND.accent }]}>
                  <Ionicons name="pricetag" size={14} color={BRAND.accent} />
                  <ThemedText type="small" numberOfLines={1} style={styles.offerText}>
                    {o.title}
                  </ThemedText>
                </Pressable>
              ))}
            </View>
          ) : null}
          {cardExpanded ? null : cardPosts === null ? (
            <ActivityIndicator color={theme.textSecondary} />
          ) : cardPosts.length === 0 && selected.kind === 'venue' ? (
            <ThemedText type="small" themeColor="textSecondary">
              No photos here yet.
            </ThemedText>
          ) : (
            <View style={styles.thumbRow}>
              {cardPosts.slice(0, 4).map((p, i) => {
                // #111: the last tile says how many more there are and unfolds the card.
                const more = i === 3 ? Math.max(selected.pin.post_count, cardPosts.length) - 3 : 0;
                return (
                  <Pressable
                    key={p.id}
                    onPress={() => (more > 1 ? setExpanded(true) : router.push(`/post/${p.id}`))}
                    accessibilityLabel={more > 1 ? `Show all ${more + 3} photos` : 'Open photo'}
                    style={styles.thumbWrap}>
                    <Image source={mediaSource(p.signed)} style={styles.thumb} contentFit="cover" />
                    {more > 1 ? (
                      <View style={styles.moreTile}>
                        <ThemedText type="smallBold" style={styles.moreText}>
                          +{more}
                        </ThemedText>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )}
          {selected.kind === 'venue' ? (
            <View style={styles.actionRow}>
              <View style={styles.actionBtn}>
                <Button title="Open page" onPress={() => openPlacePage(selected.pin)} />
              </View>
              <View style={styles.actionBtn}>
                <Button title="Directions" variant="secondary" onPress={() => directions(selected.pin)} />
              </View>
              {cardBiz?.menu_url ? (
                <View style={styles.actionBtn}>
                  <Button
                    title="Menu"
                    variant="secondary"
                    onPress={() => {
                      recordBusinessInsight(cardBiz.business_id, 'menu_click');
                      void Linking.openURL(cardBiz.menu_url!);
                    }}
                  />
                </View>
              ) : null}
              {cardBiz?.booking_url ? (
                <View style={styles.actionBtn}>
                  <Button
                    title="Book"
                    variant="secondary"
                    onPress={() => {
                      recordBusinessInsight(cardBiz.business_id, 'booking_click');
                      void Linking.openURL(cardBiz.booking_url!);
                    }}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
          {cardExpanded ? (
            allPosts === null ? (
              <ActivityIndicator style={{ padding: 16 }} color={theme.textSecondary} />
            ) : (
              <FlatList
                data={allPosts}
                numColumns={3}
                keyExtractor={(p) => p.id}
                style={styles.fill}
                columnWrapperStyle={styles.gridRow}
                contentContainerStyle={[styles.gridContent, { paddingBottom: insets.bottom + 8 }]}
                ListHeaderComponent={
                  <ThemedText type="small" themeColor="textSecondary" style={styles.gridCount}>
                    {allPosts.length} photo{allPosts.length === 1 ? '' : 's'} · most liked first
                  </ThemedText>
                }
                ListEmptyComponent={
                  <ThemedText type="small" themeColor="textSecondary" style={styles.centerText}>
                    No public photos from here yet.
                  </ThemedText>
                }
                renderItem={({ item }) => (
                  <Pressable
                    onPress={() => router.push(`/post/${item.id}`)}
                    accessibilityRole="button"
                    accessibilityLabel="Open photo"
                    style={[styles.gridCell, { width: gridCellW }]}>
                    <Image
                      source={mediaSource(item.signed)}
                      style={styles.thumb}
                      contentFit="cover"
                      recyclingKey={item.id}
                    />
                  </Pressable>
                )}
              />
            )
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** #88: which pin wins when two overlap. Drawing order alone doesn't decide it on
 *  iPhone, so photo pins are lifted explicitly; grey suggestions sit at the bottom. */
const Z = { hollow: 1, area: 2, part: 3, overflow: 4, venue: 5, photo: 6, sponsored: 7 } as const;

/** Neutral pin colour for customer-tagged (unclaimed) places. */
const PIN_DARK = '#2A2A28';
/** Stage 2 hollow pins: outline and text, quieter than any photo pin. */
const HOLLOW_LINE = '#8C8984';
const HOLLOW_INK = '#5F5C57';

// Lifts chips off the map tiles; kept subtle so iOS marker bitmaps don't clip it.
const PIN_SHADOW = {
  shadowColor: '#000',
  shadowOffset: { width: 0, height: 2 },
  shadowOpacity: 0.18,
  shadowRadius: 3,
  elevation: 3,
} as const;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  centerText: { textAlign: 'center' },
  pinCol: { alignItems: 'center' },
  venuePin: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: '#fff',
    maxWidth: 180,
    ...PIN_SHADOW,
  },
  bizPin: { backgroundColor: BRAND.accent, paddingHorizontal: 10, paddingVertical: 5 },
  gemPin: { backgroundColor: PIN_DARK, paddingHorizontal: 8, paddingVertical: 4 },
  pinStem: { width: 2, height: 6 },
  cellPin: {
    minWidth: 28,
    height: 28,
    borderRadius: 14,
    paddingHorizontal: 7,
    backgroundColor: 'rgba(245, 81, 14, 0.8)',
    borderWidth: 2,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    ...PIN_SHADOW,
  },
  mergePin: {
    minWidth: 30,
    height: 30,
    borderRadius: 15,
    paddingHorizontal: 8,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
    ...PIN_SHADOW,
  },
  // Beyond-the-budget "+N" bubble: visually quieter than the accent merge
  // bubble, so the budgeted chips stay the loudest thing on the map.
  // Stage 3 area bubble: small and slightly see-through, so the venue's name
  // chip stays the main mark and the bubbles read as "parts of it".
  partPin: {
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    paddingHorizontal: 6,
    borderWidth: 2,
    borderColor: '#fff',
    opacity: 0.85,
    alignItems: 'center',
    justifyContent: 'center',
  },
  partText: { color: '#fff', fontSize: 11, lineHeight: 14 },
  overflowPin: {
    minWidth: 30,
    height: 30,
    borderRadius: 15,
    paddingHorizontal: 8,
    backgroundColor: 'rgba(42, 42, 40, 0.85)',
    borderWidth: 2,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hollowPin: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: HOLLOW_LINE,
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    paddingHorizontal: 7,
    paddingVertical: 3,
    maxWidth: 150,
  },
  hollowText: { color: HOLLOW_INK, fontSize: 12, lineHeight: 15 },
  // Best-liked photo above a venue's name chip at street zoom.
  photoPin: {
    width: 52,
    height: 52,
    borderRadius: 12,
    borderWidth: 2.5,
    marginBottom: 3,
  },
  weekChip: {
    position: 'absolute',
    top: 10,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  filterChip: { top: 52 },
  loadingChip: {
    position: 'absolute',
    top: 10,
    left: 12,
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  findMe: {
    position: 'absolute',
    right: 12,
    bottom: 16,
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    ...PIN_SHADOW,
  },
  hint: {
    position: 'absolute',
    top: 54,
    left: 12,
    right: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  adChip: {
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
    borderRadius: 6,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  adChipText: { color: '#fff', fontSize: 9, fontWeight: '700', lineHeight: 12 },
  pinText: { color: '#fff' },
  card: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
  },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  cardTitle: { flex: 1, gap: 2 },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cardName: { flexShrink: 1 },
  bizBadge: {
    backgroundColor: 'rgba(245, 81, 14, 0.12)',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  bizBadgeText: { color: BRAND.accent, fontSize: 10, fontWeight: '700' },
  thumbRow: { flexDirection: 'row', gap: 6 },
  bizBlock: { gap: 6 },
  offerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 5,
    alignSelf: 'flex-start',
  },
  offerText: { flexShrink: 1 },
  // Up to four buttons (Open page, Directions, Menu, Book): two per row.
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  actionBtn: { flexGrow: 1, flexBasis: '40%' },
  // #111: the place card's handle, "+N" tile and unfolded grid.
  placeCard: { paddingTop: 4 },
  cardExpanded: { top: 12 },
  cardDragZone: { gap: 6 },
  dragHandleWrap: { alignSelf: 'center', paddingVertical: 4, paddingHorizontal: 24 },
  dragHandle: { width: 38, height: 5, borderRadius: 3, opacity: 0.5 },
  cardNamePress: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 1 },
  moreTile: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  moreText: { color: '#fff', fontSize: 16 },
  gridContent: { gap: 4 },
  gridRow: { gap: 4 },
  gridCell: { aspectRatio: 1, borderRadius: 6, overflow: 'hidden' },
  gridCount: { marginBottom: 2 },
  thumbWrap: { flex: 1, aspectRatio: 1, borderRadius: 8, overflow: 'hidden' },
  thumb: { width: '100%', height: '100%' },
});
