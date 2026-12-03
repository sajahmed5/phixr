import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BRAND, TAB_BAR_CLEARANCE } from '@/constants/config';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useTheme } from '@/hooks/use-theme';
import { notify } from '@/lib/confirm';
import { followUser } from '@/lib/profile';
import { fetchDiscover, type DeckCard } from '@/lib/deck';
import { mediaSource, resolveThumbMedia } from '@/lib/media';
import {
  ACCOUNTS_PAGE,
  PAGE,
  addRecentSearch,
  recommendedAccounts,
  clearRecentSearches,
  geocodePlaces,
  getExploreInterests,
  getLocalTrending,
  getRecentSearches,
  getSearchSettings,
  resetSearchCenter,
  getSponsoredResults,
  recordSponsoredClick,
  SEARCH_CATEGORIES,
  searchAccounts,
  searchPosts,
  searchTags,
  setSearchCenter,
  saveSearchLocation,
  setSearchLocationFromDevice,
  setSearchRadius,
  trendingTags,
  unfollowAccount,
  type AccountHit,
  type ExploreInterest,
  type GeoPlace,
  type RecentSearch,
  categoryParam,
  type CategoryKey,
  type SearchMode,
  type SearchPost,
  type SponsoredResult,
  type SearchSettings,
  type TagHit,
} from '@/lib/search';
import { LocalMap } from '@/components/search/local-map';
import { AppTextInput } from '@/components/ui/app-text';
import { MessagesButton } from '@/components/messages-button';
import { LikeCountBadge } from '@/components/ui/like-count-badge';
import { LikedBadge } from '@/components/ui/liked-badge';
import { NameWithTick } from '@/components/ui/tick';
import { useMyLikes } from '@/lib/my-likes';
import { useAndroidBack } from '@/lib/use-android-back';
import { useHideOthersLikeCounts } from '@/lib/wellbeing';

const MODES: { key: SearchMode; label: string }[] = [
  { key: 'worldwide', label: 'Worldwide' },
  { key: 'local', label: 'Local' },
  { key: 'tags', label: 'Tags' },
  { key: 'accounts', label: 'Accounts' },
];
const RADII = [1, 5, 10, 25, 50];
const LAST_VIEW_KEY = 'phixr.discover.view';
/** #110: photo grid — square tiles with soft corners, a small gap and side margin. */
const TILE_GAP = 4;
const GRID_PAD = 4;
/** How many posts Trending shows; Local tops up to this with popular ones. */
const TRENDING_COUNT = 30;

/** Horizontal row for the interest bubbles. */
function ScrollViewH({ children }: { children: React.ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.bubbles}>
      {children}
    </ScrollView>
  );
}

export default function DiscoverScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<SearchMode>('worldwide');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');

  const [posts, setPosts] = useState<SearchPost[]>([]);
  const [accounts, setAccounts] = useState<AccountHit[]>([]);
  const [related, setRelated] = useState<AccountHit[]>([]); // "related accounts" above worldwide grid
  const [tags, setTags] = useState<TagHit[]>([]);
  const [recents, setRecents] = useState<RecentSearch[]>([]);
  const [recommended, setRecommended] = useState<AccountHit[]>([]);
  const [settings, setSettings] = useState<SearchSettings | null>(null);

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState(false);
  const [relocating, setRelocating] = useState(false);
  // Part 7: category filter chips, Grid/Map toggle, sponsored strip (Local).
  // #90: chips combine (Food + Drink); `category` is what the server takes ("food,drink").
  const [chips, setChips] = useState<CategoryKey[]>([]);
  const category = useMemo(() => categoryParam(chips), [chips]);
  const [localView, setLocalView] = useState<'grid' | 'map'>('grid');
  // Discover opens on the grid, or on the map if that's where you were last time.
  const viewRestored = useRef(false);
  useEffect(() => {
    AsyncStorage.getItem(LAST_VIEW_KEY)
      .then((v) => {
        if (v === 'map') {
          setMode('local');
          setLocalView('map');
        }
      })
      .catch(() => {})
      .finally(() => {
        viewRestored.current = true;
      });
  }, []);
  useEffect(() => {
    if (!viewRestored.current) return;
    void AsyncStorage.setItem(LAST_VIEW_KEY, mode === 'local' && localView === 'map' ? 'map' : 'grid').catch(() => {});
  }, [mode, localView]);
  const [sponsored, setSponsored] = useState<SponsoredResult[]>([]);
  // #110: the page rests on "Search & Discover" (interests + Trending). Tapping the
  // box switches to searching: Cancel, the Food / Drink / Shops / Things to do chips
  // and recent searches. It stays in that state until Cancel, so a tap below the box
  // (which puts the keyboard away, #112) doesn't snap the page back.
  const [active, setActive] = useState(false);
  const inputRef = useRef<TextInput>(null);

  const runId = useRef(0); // guards against out-of-order (cancels stale responses)
  const offset = useRef(0);

  // Debounce the query (300ms).
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  // Load recents once; trending is fetched by the tags view itself when empty.
  useEffect(() => {
    void getRecentSearches().then(setRecents);
  }, []);
  useEffect(() => {
    if (mode === 'local' && !settings) void getSearchSettings().then(setSettings).catch(() => {});
  }, [mode, settings]);

  // #30: opening Local points the search at where you actually are — iOS asks for
  // permission the first time, then this refreshes silently on each visit. A denial
  // just leaves "No location set" with the retry button below.
  useEffect(() => {
    if (mode !== 'local') return;
    let alive = true;
    void setSearchLocationFromDevice()
      .then(async (ok) => {
        if (ok && alive) setSettings(await getSearchSettings());
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [mode]);

  // #34: the empty Accounts tab shows people ranked by your liked tags.
  useEffect(() => {
    if (mode !== 'accounts' || recommended.length > 0) return;
    void recommendedAccounts(10).then(setRecommended).catch(() => {});
  }, [mode, recommended.length]);


  const q = debounced;
  const empty = q.length === 0;
  // A category chip works on its own (28 Nov): with nothing typed, Food / Drink / Shops /
  // Things to do browse every photo in that group instead of showing recents.
  const browsing = empty && !!category && (mode === 'worldwide' || mode === 'local');
  const noQuery = empty && !browsing;

  // Run the active search whenever mode or query changes.
  const runSearch = useCallback(async () => {
    const id = ++runId.current;
    offset.current = 0;
    setError(false);
    if (mode === 'tags') {
      // Tags: trending when empty, autocomplete otherwise. Always instant-ish.
      setLoading(true);
      try {
        const rows = empty ? await trendingTags(30) : await searchTags(q, 30);
        if (id === runId.current) setTags(rows);
      } catch {
        if (id === runId.current) setError(true);
      } finally {
        if (id === runId.current) setLoading(false);
      }
      return;
    }
    if (noQuery) {
      // Worldwide/Local/Accounts show recents (not results) on an empty field.
      // #95: this run replaces any search still in flight, and that one is no longer
      // allowed to turn the spinner off (stale run id) — so this run must. Without it,
      // clearing the box mid-search left the spinner on for good once Recents (which
      // covered it) were cleared or absent.
      setLoading(false);
      setPosts([]);
      setAccounts([]);
      setRelated([]);
      setHasMore(false);
      return;
    }
    setLoading(true);
    try {
      if (mode === 'accounts') {
        const rows = await searchAccounts(q, 0);
        if (id !== runId.current) return;
        setAccounts(rows);
        setHasMore(rows.length === ACCOUNTS_PAGE);
      } else {
        const [rows, rel, sp] = await Promise.all([
          searchPosts(mode, q, 0, PAGE, category),
          mode === 'worldwide' ? searchAccounts(q, 0, 4) : Promise.resolve([] as AccountHit[]),
          mode === 'local' ? getSponsoredResults(q) : Promise.resolve([] as SponsoredResult[]),
        ]);
        if (id !== runId.current) return;
        setPosts(rows);
        setRelated(rel);
        setSponsored(sp);
        setHasMore(rows.length === PAGE);
      }
    } catch {
      if (id === runId.current) setError(true);
    } finally {
      if (id === runId.current) setLoading(false);
    }
  }, [mode, q, empty, noQuery, category]);

  // Bumped whenever you choose where to search (a place — even the same one again —
  // "Use my location", or a radius), so the map re-centres there (#91).
  const [frameNonce, setFrameNonce] = useState(0);
  const reframe = useCallback(() => setFrameNonce((n) => n + 1), []);

  /**
   * #89/#91: search where the phone is RIGHT NOW. Fresh position (asks for permission
   * the first time), any picked city cleared, so the bar reads "My location" and the
   * grid and map agree. `coords` comes from the map's find-me button, which has just
   * read the position itself; there the map stays zoomed in on you (no re-frame).
   */
  const goToMyLocation = useCallback(
    async (coords?: { lat: number; lon: number }): Promise<boolean> => {
      const ok = coords
        ? await saveSearchLocation(coords.lat, coords.lon).catch(() => false)
        : await setSearchLocationFromDevice().catch(() => false);
      if (!ok) {
        notify('Location is off', 'Allow Phixr to use your location in Settings, then try again.');
        return false;
      }
      await resetSearchCenter().catch(() => {});
      setSettings(await getSearchSettings().catch(() => null));
      if (!coords) reframe();
      void runSearch();
      return true;
    },
    [reframe, runSearch],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data-loader; runSearch sets loading/results internally
    void runSearch();
  }, [runSearch]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore || noQuery || mode === 'tags') return;
    const id = runId.current;
    setLoadingMore(true);
    offset.current += mode === 'accounts' ? ACCOUNTS_PAGE : PAGE;
    try {
      if (mode === 'accounts') {
        const rows = await searchAccounts(q, offset.current);
        if (id !== runId.current) return;
        setAccounts((prev) => [...prev, ...rows]);
        setHasMore(rows.length === ACCOUNTS_PAGE);
      } else {
        const rows = await searchPosts(mode, q, offset.current, PAGE, category);
        if (id !== runId.current) return;
        setPosts((prev) => [...prev, ...rows]);
        setHasMore(rows.length === PAGE);
      }
    } catch {
      /* keep what we have */
    } finally {
      if (id === runId.current) setLoadingMore(false);
    }
  }, [loadingMore, hasMore, noQuery, mode, q, category]);

  const remember = useCallback(() => {
    if (q.length >= 2) {
      const entry = { term: q, mode };
      void addRecentSearch(entry);
      setRecents((prev) => [entry, ...prev.filter((r) => !(r.term === q && r.mode === mode))].slice(0, 12));
    }
  }, [q, mode]);

  const openDeck = useCallback(
    (start: number) => {
      remember();
      // The chip goes with it, so the swipe deck shows the same photos as the grid.
      router.push({ pathname: '/deck', params: { mode, q, start: String(start), ...(category ? { category } : {}) } });
    },
    [mode, q, category, remember],
  );

  // ---- render helpers -------------------------------------------------------
  // #90: the Local map opens with nothing typed too — browse the area, most popular
  // places first. Recents only stand in for the grid.
  const mapOpen = mode === 'local' && localView === 'map';
  // Promote on the map: while browsing the map with nothing typed, one bought spot near
  // you shows (labelled Sponsored). Typing a search swaps in that search's spots instead.
  useEffect(() => {
    if (!mapOpen || !noQuery) return;
    let alive = true;
    void getSponsoredResults('').then((rows) => {
      if (alive) setSponsored(rows);
    });
    return () => {
      alive = false;
    };
  }, [mapOpen, noQuery, frameNonce]);
  const searching = active || query.length > 0 || chips.length > 0;
  const showRecents = searching && noQuery && !mapOpen && mode !== 'tags' && recents.length > 0;

  const cancelSearch = () => {
    setQuery('');
    setChips([]);
    setActive(false);
    inputRef.current?.blur();
    Keyboard.dismiss();
  };
  // Android's back button does the same while typing.
  useAndroidBack(searching, cancelSearch);

  return (
    <ThemedView style={{ flex: 1, paddingTop: insets.top }}>
      {/* A tab now (Saj, 3 December): Search and the map are Phixr's main draw. No header
          or back arrow; Messages sits top right, like on Home, Following and Profile. */}
      {!searching ? (
        <View style={styles.heroRow}>
          <View style={styles.hero}>
            <ThemedText type="subtitle" style={styles.heroTitle}>
              Search &amp; <ThemedText type="subtitle" style={[styles.heroTitle, { color: BRAND.accent }]}>Discover</ThemedText>
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              People, posts, places and interests
            </ThemedText>
          </View>
          <MessagesButton style={styles.heroMessages} />
        </View>
      ) : null}

      {/* Search field */}
      <View style={styles.searchRow}>
      <View
        style={[
          styles.searchBar,
          styles.searchBarGrow,
          { backgroundColor: theme.backgroundElement, borderColor: searching ? BRAND.accent : theme.border },
        ]}>
        <Ionicons name="search" size={18} color={BRAND.accent} />
        <AppTextInput
          ref={inputRef}
          onFocus={() => setActive(true)}
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={remember}
          placeholder={placeholderFor(mode)}
          placeholderTextColor={theme.textSecondary}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          style={[styles.input, { color: theme.text }]}
          // No autoFocus: land on the trending grid; the keyboard only comes up when
          // the search bar is tapped. (The relocation sheet keeps its autoFocus — there
          // typing is the only thing to do.)
        />
        {query.length > 0 ? (
          <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear">
            <Ionicons name="close-circle" size={18} color={theme.textSecondary} />
          </Pressable>
        ) : null}
      </View>
      {searching ? (
        <Pressable onPress={cancelSearch} hitSlop={8} accessibilityRole="button" style={styles.cancel}>
          <ThemedText type="small" style={{ color: BRAND.accent, fontWeight: '600' }}>
            Cancel
          </ThemedText>
        </Pressable>
      ) : null}
      </View>

      {/* #112: any touch below the search box (map, grid, chips, recents) puts the
          keyboard away. onTouchStart only observes, so the touch still lands. */}
      <View style={{ flex: 1 }} onTouchStart={() => Keyboard.dismiss()}>
      {/* Mode toggles */}
      <View style={styles.toggles}>
        {MODES.map((m) => {
          // The map is Local's other view; its own chip makes it easy to find (report 129).
          const active = m.key === mode && !(m.key === 'local' && localView === 'map');
          return (
            <Pressable
              key={m.key}
              onPress={() => {
                setMode(m.key);
                if (m.key === 'local') setLocalView('grid');
              }}
              style={[
                styles.toggle,
                { borderColor: theme.border },
                active && { backgroundColor: BRAND.accent, borderColor: BRAND.accent },
              ]}>
              <ThemedText type="small" style={{ color: active ? '#fff' : theme.textSecondary, fontWeight: '700' }}>
                {m.label}
              </ThemedText>
            </Pressable>
          );
        })}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: mapOpen }}
          onPress={() => {
            setMode('local');
            setLocalView('map');
          }}
          style={[
            styles.toggle,
            styles.mapToggle,
            { borderColor: theme.border },
            mapOpen && { backgroundColor: BRAND.accent, borderColor: BRAND.accent },
          ]}>
          <Ionicons name="map-outline" size={13} color={mapOpen ? '#fff' : theme.textSecondary} />
          <ThemedText type="small" style={{ color: mapOpen ? '#fff' : theme.textSecondary, fontWeight: '700' }}>
            Map
          </ThemedText>
        </Pressable>
      </View>

      {/* Local relocation bar */}
      {mode === 'local' ? (
        <RelocationBar
          settings={settings}
          onOpen={() => setRelocating(true)}
          onReset={() => void goToMyLocation()}
          onRadius={async (miles) => {
            await setSearchRadius(miles);
            setSettings((s) => (s ? { ...s, radius_miles: miles } : s));
            reframe();
            void runSearch();
          }}
          onUseMine={() => void goToMyLocation()}
          localView={localView}
          onToggleView={() => setLocalView((v) => (v === 'grid' ? 'map' : 'grid'))}
        />
      ) : null}

      {/* Part 7A: category chips — only while searching (#110). The Local Map/Grid
          toggle lives on the location card, so it's always there. */}
      {searching && (mode === 'local' || mode === 'worldwide') ? (
        <View style={styles.filterRow}>
          {SEARCH_CATEGORIES.map((c) => {
            const on = chips.includes(c.key);
            return (
              <Pressable
                key={c.key}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => setChips((cur) => (on ? cur.filter((k) => k !== c.key) : [...cur, c.key]))}
                style={[
                  styles.filterChip,
                  { borderColor: theme.border },
                  on && { backgroundColor: BRAND.accent, borderColor: BRAND.accent },
                ]}>
                <ThemedText type="small" style={{ color: on ? '#fff' : theme.textSecondary, fontWeight: '600' }}>
                  {c.label}
                </ThemedText>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* Part 7D: sponsored placements — always labelled, always real distance. */}
      {mode === 'local' && localView === 'grid' && !noQuery && sponsored.length > 0 ? (
        <View style={styles.sponsoredWrap}>
          {sponsored.map((sp) => (
            <Pressable
              key={sp.id}
              onPress={() => {
                recordSponsoredClick(sp.id);
                router.push({ pathname: '/u/[handle]', params: { handle: sp.business_handle } });
              }}
              style={[styles.sponsoredRow, { borderColor: theme.border }]}>
              <View style={styles.sponsoredInfo}>
                <ThemedText type="smallBold" numberOfLines={1}>
                  {sp.venue_name}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {sp.distance_m < 1609
                    ? `${Math.max(1, Math.round(sp.distance_m / 80))} min walk`
                    : `${(sp.distance_m / 1609.34).toFixed(1)} miles`}
                  {' · @'}
                  {sp.business_handle}
                </ThemedText>
              </View>
              <View style={[styles.sponsoredBadge, { borderColor: theme.border }]}>
                <ThemedText type="small" themeColor="textSecondary">
                  Sponsored
                </ThemedText>
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}

      {/* Body */}
      {showRecents ? (
        <RecentList
          recents={recents}
          onPick={(r) => {
            setMode(r.mode);
            setQuery(r.term);
          }}
          onClear={async () => {
            await clearRecentSearches();
            setRecents([]);
          }}
        />
      ) : loading && !(mode === 'local' && localView === 'map') ? (
        // #83: the map stays on screen while a new search loads — swapping it for a
        // spinner rebuilt it from scratch, which threw the view back to your location.
        <View style={styles.center}>
          <ActivityIndicator color={theme.textSecondary} />
        </View>
      ) : error ? (
        <View style={styles.center}>
          <ThemedText type="default" themeColor="textSecondary">
            Something went wrong.
          </ThemedText>
          <Pressable onPress={() => void runSearch()} hitSlop={8}>
            <ThemedText type="linkPrimary">Retry</ThemedText>
          </Pressable>
        </View>
      ) : mode === 'accounts' ? (
        <AccountsList
          data={accounts}
          empty={empty}
          recommended={recommended}
          onEndReached={loadMore}
          loadingMore={loadingMore}
          bottomInset={TAB_BAR_CLEARANCE}
          onOpen={(a) => {
            remember();
            router.push({ pathname: '/u/[handle]', params: { handle: a.handle } });
          }}
        />
      ) : mode === 'tags' ? (
        <TagsList
          data={tags}
          empty={empty}
          bottomInset={TAB_BAR_CLEARANCE}
          onOpen={(name) => {
            remember();
            router.push({ pathname: '/tag/[name]', params: { name } });
          }}
        />
      ) : mode === 'local' && localView === 'map' ? (
        // #71: the map browses the same result set as the grid — pins follow
        // the live query and chip.
        <LocalMap
          query={query}
          category={category}
          sponsored={sponsored}
          // Where the map opens: changes only when you choose a location or radius —
          // never on a new search (#83), and not on find-me (it's already on you).
          viewKey={settings ? `frame-${frameNonce}` : null}
          radiusMiles={settings?.radius_miles ?? 10}
          onLocated={(c) => goToMyLocation(c)}
        />
      ) : (
        <PostsGrid
          data={posts}
          related={mode === 'worldwide' ? related : []}
          empty={noQuery}
          showInterests={!searching}
          // Local's Trending reloads when you move the search or change the radius.
          trendingKey={mode === 'local' ? `local-${settings?.center_label ?? ''}-${settings?.has_actual_location ?? ''}-${settings?.radius_miles ?? ''}-${frameNonce}` : 'world'}
          mode={mode}
          localReady={mode !== 'local' || !!(settings && (settings.center_label || settings.has_actual_location))}
          settingsLoaded={!!settings}
          onOpen={openDeck}
          onOpenAccount={(a) => router.push({ pathname: '/u/[handle]', params: { handle: a.handle } })}
          onEndReached={loadMore}
          loadingMore={loadingMore}
          bottomInset={TAB_BAR_CLEARANCE}
        />
      )}

      </View>

      {relocating ? (
        <PlaceSearchSheet
          onClose={() => setRelocating(false)}
          onPick={async (p) => {
            await setSearchCenter(p.lat, p.lon, p.label);
            const s = await getSearchSettings();
            setSettings(s);
            setRelocating(false);
            reframe();
            void runSearch();
          }}
          onUseCurrent={async () => {
            if (await goToMyLocation()) setRelocating(false);
          }}
        />
      ) : null}
    </ThemedView>
  );
}

function placeholderFor(mode: SearchMode) {
  switch (mode) {
    case 'accounts':
      return 'Search people';
    case 'tags':
      return 'Search tags';
    case 'local':
      return 'Search nearby';
    default:
      return 'Search Phixr';
  }
}

// ---------------------------------------------------------------------------
function RelocationBar({
  settings,
  onOpen,
  onReset,
  onRadius,
  onUseMine,
  localView,
  onToggleView,
}: {
  settings: SearchSettings | null;
  onOpen: () => void;
  onReset: () => void;
  onRadius: (miles: number) => void;
  onUseMine: () => void;
  localView: 'grid' | 'map';
  onToggleView: () => void;
}) {
  const theme = useTheme();
  const relocated = !!settings?.center_label;
  const where = relocated ? settings!.center_label! : settings?.has_actual_location ? 'My location' : 'No location set';
  return (
    <View style={[styles.reloc, { borderColor: theme.border }]}>
      <View style={styles.relocRow}>
        <Ionicons name="location" size={15} color={theme.tint} />
        <ThemedText type="small" numberOfLines={1} style={{ flex: 1 }}>
          Searching: <ThemedText type="smallBold">{where}</ThemedText>
        </ThemedText>
        {/* #87: "Change" alone wasn't clear — say what it changes. */}
        <Pressable onPress={onOpen} hitSlop={6} accessibilityRole="button">
          <ThemedText type="small" style={{ color: theme.tint, fontWeight: '700' }}>
            Change location
          </ThemedText>
        </Pressable>
      </View>
      {relocated ? (
        <Pressable onPress={onReset} hitSlop={6} style={{ marginTop: 6, alignSelf: 'flex-start' }} accessibilityRole="button">
          <ThemedText type="small" style={{ color: theme.textSecondary, fontWeight: '600' }}>
            Use my location
          </ThemedText>
        </Pressable>
      ) : null}
      {/* Only reachable when auto-capture failed (permission denied) — the retry path. */}
      {!relocated && !settings?.has_actual_location ? (
        <Pressable onPress={onUseMine} hitSlop={6} style={{ marginTop: 6 }}>
          <ThemedText type="small" style={{ color: theme.tint, fontWeight: '700' }}>
            Use current location
          </ThemedText>
        </Pressable>
      ) : null}
      <View style={styles.radii}>
        {RADII.map((r) => {
          const active = settings?.radius_miles === r;
          return (
            <Pressable
              key={r}
              onPress={() => onRadius(r)}
              style={[styles.chip, { borderColor: theme.border }, active && { backgroundColor: BRAND.accent, borderColor: BRAND.accent }]}>
              <ThemedText type="small" style={{ color: active ? '#fff' : theme.textSecondary }}>
                {r} mi
              </ThemedText>
            </Pressable>
          );
        })}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localView === 'grid' ? 'Show map' : 'Show grid'}
          onPress={onToggleView}
          style={[styles.chip, styles.mapToggle, { borderColor: theme.border }]}>
          <Ionicons name={localView === 'grid' ? 'map-outline' : 'grid-outline'} size={14} color={theme.textSecondary} />
          <ThemedText type="small" style={{ color: theme.textSecondary, fontWeight: '600' }}>
            {localView === 'grid' ? 'Map' : 'Grid'}
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

function RecentList({
  recents,
  onPick,
  onClear,
}: {
  recents: RecentSearch[];
  onPick: (r: RecentSearch) => void;
  onClear: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1 }}>
      <View style={styles.sectionHead}>
        <ThemedText type="smallBold" themeColor="textSecondary">
          RECENT
        </ThemedText>
        <Pressable onPress={onClear} hitSlop={6}>
          <ThemedText type="small" style={{ color: theme.tint }}>
            Clear
          </ThemedText>
        </Pressable>
      </View>
      <FlatList
        data={recents}
        keyExtractor={(r, i) => `${r.mode}:${r.term}:${i}`}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <Pressable onPress={() => onPick(item)} style={[styles.recentRow, { borderColor: theme.border }]}>
            <Ionicons name="time-outline" size={18} color={theme.textSecondary} />
            <ThemedText type="default" style={{ flex: 1 }}>
              {item.term}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {item.mode}
            </ThemedText>
          </Pressable>
        )}
      />
    </View>
  );
}

function AccountsList({
  data,
  empty,
  recommended,
  onOpen,
  onEndReached,
  loadingMore,
  bottomInset,
}: {
  data: AccountHit[];
  empty: boolean;
  recommended: AccountHit[];
  onOpen: (a: AccountHit) => void;
  onEndReached: () => void;
  loadingMore: boolean;
  bottomInset: number;
}) {
  if (empty && recommended.length > 0) {
    return (
      <FlatList
        data={recommended}
        keyExtractor={(a) => a.id}
        ListHeaderComponent={
          <ThemedText type="smallBold" themeColor="textSecondary" style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
            Recommended for you
          </ThemedText>
        }
        contentContainerStyle={{ paddingBottom: bottomInset + 24 }}
        renderItem={({ item }) => <AccountRow account={item} onOpen={onOpen} />}
      />
    );
  }
  if (empty) return <EmptyState icon="people-outline" text="Search by handle or name." />;
  if (data.length === 0) return <EmptyState icon="sad-outline" text="No accounts match that." />;
  return (
    <FlatList
      data={data}
      keyExtractor={(a) => a.id}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: bottomInset + 16 }}
      renderItem={({ item }) => <AccountRow account={item} onOpen={onOpen} />}
      onEndReachedThreshold={0.5}
      onEndReached={onEndReached}
      ListFooterComponent={loadingMore ? <ActivityIndicator style={{ padding: 16 }} /> : null}
    />
  );
}

function AccountRow({ account, onOpen }: { account: AccountHit; onOpen: (a: AccountHit) => void }) {
  const theme = useTheme();
  const [status, setStatus] = useState(account.follow_status);
  const [busy, setBusy] = useState(false);
  const label = status === 'accepted' ? 'Following' : status === 'pending' ? 'Requested' : account.is_private ? 'Request' : 'Follow';
  const shielded = account.follower_count === null;
  const filled = status === null;

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    const prev = status;
    try {
      if (status === null) setStatus(await followUser(account));
      else {
        await unfollowAccount(account.id);
        setStatus(null);
      }
    } catch (e) {
      setStatus(prev);
      notify(
        'Couldn’t update follow',
        e instanceof Error && e.message.startsWith('Adults') ? e.message : 'Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Pressable onPress={() => onOpen(account)} style={[styles.acctRow, { borderColor: theme.border }]}>
      {account.avatar_url ? (
        <Image source={{ uri: account.avatar_url }} style={styles.acctAvatar} contentFit="cover" />
      ) : (
        <View style={[styles.acctAvatar, styles.avatarFallback, { backgroundColor: theme.backgroundSelected }]}>
          <ThemedText type="smallBold">{(account.display_name || account.handle).slice(0, 1).toUpperCase()}</ThemedText>
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <NameWithTick handle={account.handle}>
          <ThemedText type="smallBold" numberOfLines={1}>
            {account.display_name}
          </ThemedText>
        </NameWithTick>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {shielded
            ? `@${account.handle}`
            : `@${account.handle} · ${account.follower_count} ${account.follower_count === 1 ? 'follower' : 'followers'}`}
        </ThemedText>
      </View>
      {/* An under-18 this adult can't see (UK rules): no count and no Follow button. The
          server sends no follower count for them. */}
      {shielded && status === null ? null : (
        <Pressable
          onPress={toggle}
          disabled={busy}
          style={[
            styles.followBtn,
            filled ? { backgroundColor: BRAND.accent, borderColor: BRAND.accent } : { borderColor: theme.border },
          ]}>
          <ThemedText type="small" style={{ color: filled ? '#fff' : theme.text, fontWeight: '700' }}>
            {label}
          </ThemedText>
        </Pressable>
      )}
    </Pressable>
  );
}

function TagsList({
  data,
  empty,
  onOpen,
  bottomInset,
}: {
  data: TagHit[];
  empty: boolean;
  onOpen: (name: string) => void;
  bottomInset: number;
}) {
  if (data.length === 0) return <EmptyState icon="pricetag-outline" text={empty ? 'No trending tags yet.' : 'No tags match that.'} />;
  return (
    <FlatList
      data={data}
      keyExtractor={(t) => t.name}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: bottomInset + 16 }}
      ListHeaderComponent={
        empty ? (
          <View style={styles.sectionHead}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              TRENDING
            </ThemedText>
          </View>
        ) : null
      }
      renderItem={({ item }) => <TagRow tag={item} onOpen={onOpen} />}
    />
  );
}

function TagRow({ tag, onOpen }: { tag: TagHit; onOpen: (name: string) => void }) {
  const theme = useTheme();
  // Tags aren't "followed" — tapping a tag opens its posts (then tap a post to swipe).
  return (
    <Pressable onPress={() => onOpen(tag.name)} style={[styles.tagRow, { borderColor: theme.border }]}>
      <View style={[styles.tagIcon, { backgroundColor: theme.backgroundSelected }]}>
        <ThemedText type="smallBold" style={{ color: theme.tint }}>
          #
        </ThemedText>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <ThemedText type="smallBold" numberOfLines={1}>
          #{tag.name}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {tag.usage_count} {tag.usage_count === 1 ? 'post' : 'posts'}
        </ThemedText>
      </View>
      <Ionicons name="chevron-forward" size={18} color={theme.textSecondary} />
    </Pressable>
  );
}

function PostsGrid({
  data,
  related,
  empty,
  showInterests,
  trendingKey,
  mode,
  localReady,
  settingsLoaded,
  onOpen,
  onOpenAccount,
  onEndReached,
  loadingMore,
  bottomInset,
}: {
  data: SearchPost[];
  related: AccountHit[];
  empty: boolean;
  /** #110: the interest bubbles show while resting, not while searching. */
  showInterests: boolean;
  /** Changes when Local's search centre or radius changes, so Trending reloads. */
  trendingKey: string;
  mode: SearchMode;
  localReady: boolean;
  /** False while we don't yet know whether a location is set. */
  settingsLoaded: boolean;
  onOpen: (start: number) => void;
  onOpenAccount: (a: AccountHit) => void;
  onEndReached: () => void;
  loadingMore: boolean;
  bottomInset: number;
}) {
  // Posts you've already liked get a small orange heart (report 116).
  const liked = useMyLikes(data.map((p) => p.id));
  const hideCounts = useHideOthersLikeCounts();
  const tileState = useMemo(() => ({ liked, hideCounts }), [liked, hideCounts]);
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const cell = Math.floor((width - GRID_PAD * 2) / 3);

  // #73: Local results lead with PLACES. Posts tagged at a venue group under a
  // venue card — a hidden gem surfaces because customers tagged it, whether or
  // not the business is on any platform — and venueless located posts follow
  // as the plain grid.
  type VenueGroup = {
    venueId: string;
    name: string;
    isBusiness: boolean;
    distanceM: number | null;
    people: number;
    posts: SearchPost[];
  };
  const venueGroups = useMemo<VenueGroup[]>(() => {
    if (mode !== 'local') return [];
    const groups = new Map<string, VenueGroup & { peopleSet: Set<string> }>();
    for (const p of data) {
      if (!p.venue_id || !p.venue_name) continue;
      let g = groups.get(p.venue_id);
      if (!g) {
        g = {
          venueId: p.venue_id,
          name: p.venue_name,
          isBusiness: !!p.venue_is_business,
          distanceM: p.distance_m ?? null,
          people: 0,
          posts: [],
          peopleSet: new Set<string>(),
        };
        groups.set(p.venue_id, g);
      }
      g.posts.push(p);
      g.peopleSet.add(p.user_id);
    }
    return [...groups.values()].map((g) => ({ ...g, people: g.peopleSet.size }));
  }, [data, mode]);
  const loose = mode === 'local' && venueGroups.length > 0 ? data.filter((p) => !p.venue_id) : data;

  // A typed search (or a chip) needs somewhere to search. With nothing typed, the page
  // below shows popular posts instead of being empty.
  if (mode === 'local' && !localReady && !empty) {
    return <EmptyState icon="location-outline" text="Set a place to search nearby — tap Change location above." />;
  }
  if (empty) {
    // No query → a "discover" grid of popular posts (ranked by your tag interests +
    // recent popularity), so Worldwide/Local aren't blank before you type.
    return (
      <DiscoverGrid
        key={trendingKey}
        bottomInset={bottomInset}
        showInterests={showInterests}
        local={mode === 'local' && localReady}
        noLocation={mode === 'local' && settingsLoaded && !localReady}
      />
    );
  }
  if (data.length === 0) {
    return <EmptyState icon="sad-outline" text="No posts match that." />;
  }

  return (
    <FlatList
      data={loose}
      // Redraw tiles when hearts or the hide-counts setting arrive after the posts.
      extraData={tileState}
      key="grid"
      numColumns={3}
      keyExtractor={(p) => p.id}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: bottomInset + 16, paddingHorizontal: GRID_PAD }}
      ListHeaderComponent={
        <View>
          {related.length > 0 ? (
            <View style={styles.related}>
              <View style={styles.sectionHead}>
                <ThemedText type="smallBold" themeColor="textSecondary">
                  ACCOUNTS
                </ThemedText>
              </View>
              {related.map((a) => (
                <AccountRow key={a.id} account={a} onOpen={onOpenAccount} />
              ))}
              <View style={styles.sectionHead}>
                <ThemedText type="smallBold" themeColor="textSecondary">
                  POSTS
                </ThemedText>
              </View>
            </View>
          ) : null}
          {venueGroups.map((g) => (
            <View key={g.venueId} style={[styles.venueCard, { borderColor: theme.border }]}>
              <View style={styles.venueHead}>
                <Ionicons
                  name={g.isBusiness ? 'storefront' : 'location-outline'}
                  size={18}
                  color={g.isBusiness ? BRAND.accent : theme.textSecondary}
                />
                <View style={styles.venueTitle}>
                  <View style={styles.venueNameRow}>
                    <ThemedText type="smallBold" numberOfLines={1} style={{ flexShrink: 1 }}>
                      {g.name}
                    </ThemedText>
                    {g.isBusiness ? (
                      <View style={styles.venueBizBadge}>
                        <ThemedText type="small" style={styles.venueBizText}>
                          BUSINESS
                        </ThemedText>
                      </View>
                    ) : null}
                  </View>
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                    {g.distanceM != null ? `${(g.distanceM / 1609.34).toFixed(1)} mi · ` : ''}
                    {g.posts.length} picture{g.posts.length === 1 ? '' : 's'} from {g.people}{' '}
                    {g.people === 1 ? 'person' : 'people'}
                  </ThemedText>
                </View>
              </View>
              <View style={styles.venueThumbs}>
                {g.posts.slice(0, 4).map((p, i) => (
                  <Pressable
                    key={p.id}
                    onPress={() => onOpen(data.indexOf(p))}
                    style={styles.venueThumbWrap}
                    accessibilityRole="button"
                    accessibilityLabel={`Open picture at ${g.name}`}>
                    <Image source={mediaSource(p.thumbnail_url)} style={styles.venueThumb} contentFit="cover" recyclingKey={p.id} />
                    {i === 3 && g.posts.length > 4 ? (
                      <View style={styles.venueMore}>
                        <ThemedText type="smallBold" style={{ color: '#fff' }}>
                          +{g.posts.length - 4}
                        </ThemedText>
                      </View>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
          {venueGroups.length > 0 && loose.length > 0 ? (
            <View style={styles.sectionHead}>
              <ThemedText type="smallBold" themeColor="textSecondary">
                MORE NEARBY
              </ThemedText>
            </View>
          ) : null}
        </View>
      }
      renderItem={({ item }) => (
        <Pressable onPress={() => onOpen(data.indexOf(item))} style={{ width: cell, height: cell, padding: TILE_GAP / 2 }}>
          <Image source={mediaSource(item.thumbnail_url)} style={styles.gridImg} contentFit="cover" recyclingKey={item.id} />
          {item.media_type === 'video' ? (
            <View style={styles.playBadge}>
              <Ionicons name="play" size={12} color="#fff" />
            </View>
          ) : null}
          {liked.has(item.id) ? <LikedBadge /> : null}
          <LikeCountBadge count={item.like_count} hidden={hideCounts} />
          {item.location_label ? (
            <View style={styles.gridLocBadge}>
              <Ionicons name="location" size={8} color="#fff" />
              <ThemedText type="small" style={styles.gridLocText} numberOfLines={1}>
                {item.location_label}
              </ThemedText>
            </View>
          ) : null}
        </Pressable>
      )}
      onEndReachedThreshold={0.5}
      onEndReached={onEndReached}
      ListFooterComponent={loadingMore ? <ActivityIndicator style={{ padding: 16 }} color={theme.textSecondary} /> : null}
    />
  );
}

function PlaceSearchSheet({
  onClose,
  onPick,
  onUseCurrent,
}: {
  onClose: () => void;
  onPick: (p: GeoPlace) => void;
  /** #89: search where the phone is right now. */
  onUseCurrent: () => Promise<void>;
}) {
  const theme = useTheme();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<GeoPlace[]>([]);
  const [loading, setLoading] = useState(false);
  // The term the current results are for — "No places found" only once a lookup for
  // what's typed has actually come back (it flashed while typing before).
  const [doneFor, setDoneFor] = useState('');
  const [locating, setLocating] = useState(false);
  const rid = useRef(0);

  useEffect(() => {
    const t = setTimeout(async () => {
      const term = q.trim();
      if (term.length < 2) {
        setResults([]);
        return;
      }
      const id = ++rid.current;
      setLoading(true);
      try {
        const r = await geocodePlaces(term);
        if (id === rid.current) setResults(r);
      } catch {
        if (id === rid.current) setResults([]);
      } finally {
        if (id === rid.current) {
          setLoading(false);
          setDoneFor(term);
        }
      }
    }, 400);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <View style={styles.sheetOverlay}>
      <Pressable style={styles.sheetBackdrop} onPress={onClose} accessibilityLabel="Close" />
      {/* #86: the panel drops down from the TOP, results listed straight under the box.
          Bottom-anchored (#31), the keyboard covered the results however it was padded. */}
      <ThemedView style={[styles.sheet, { borderColor: theme.border }]}>
        <View style={styles.sheetHead}>
          <ThemedText type="subtitle">Search a place</ThemedText>
          <Pressable onPress={onClose} hitSlop={10}>
            <Ionicons name="close" size={22} color={theme.text} />
          </Pressable>
        </View>
        {/* #89: one tap back to where you are, before typing anywhere else. */}
        <Pressable
          accessibilityRole="button"
          disabled={locating}
          onPress={async () => {
            setLocating(true);
            await onUseCurrent();
            setLocating(false);
          }}
          style={({ pressed }) => [styles.placeRow, { borderColor: theme.border }, pressed && { opacity: 0.6 }]}>
          {locating ? (
            <ActivityIndicator size="small" color={BRAND.accent} />
          ) : (
            <Ionicons name="navigate" size={16} color={BRAND.accent} />
          )}
          <ThemedText type="default" style={{ flex: 1, color: BRAND.accent, fontWeight: '600' }}>
            Use my current location
          </ThemedText>
        </Pressable>
        <ThemedText type="small" themeColor="textSecondary" style={{ marginTop: 10, marginBottom: 8 }}>
          Or search somewhere you&apos;re not — a city or area.
        </ThemedText>
        <View style={[styles.searchBar, { backgroundColor: theme.backgroundElement, borderColor: theme.border, marginVertical: 10 }]}>
          <Ionicons name="location-outline" size={18} color={theme.textSecondary} />
          <AppTextInput
            value={q}
            onChangeText={setQ}
            placeholder="e.g. Barcelona"
            placeholderTextColor={theme.textSecondary}
            autoFocus
            autoCorrect={false}
            style={[styles.input, { color: theme.text }]}
          />
        </View>
        {loading ? (
          <ActivityIndicator style={{ padding: 16 }} color={theme.textSecondary} />
        ) : (
          <FlatList
            data={results}
            keyExtractor={(p, i) => `${p.label}:${i}`}
            keyboardShouldPersistTaps="handled"
            style={{ maxHeight: 260 }}
            renderItem={({ item }) => (
              <Pressable onPress={() => onPick(item)} style={[styles.placeRow, { borderColor: theme.border }]}>
                <Ionicons name="pin-outline" size={16} color={theme.textSecondary} />
                <ThemedText type="default" numberOfLines={1} style={{ flex: 1 }}>
                  {item.label}
                </ThemedText>
              </Pressable>
            )}
            ListEmptyComponent={
              q.trim().length >= 2 && doneFor === q.trim() ? (
                <ThemedText type="small" themeColor="textSecondary" style={{ padding: 12 }}>
                  No places found.
                </ThemedText>
              ) : null
            }
          />
        )}
      </ThemedView>
    </View>
  );
}

/**
 * Default Worldwide view (no query): a grid of popular posts to browse. Fed by get_deck,
 * so it's ranked by the viewer's top tags and automatically broadened (via the explore
 * pool) toward fresh/unrelated content when there's little tag-matched material.
 */
function DiscoverGrid({
  bottomInset,
  showInterests,
  local,
  noLocation,
}: {
  bottomInset: number;
  showInterests: boolean;
  /** Local: posts near your search location first ("Trending near you"). */
  local: boolean;
  /** Local with no location set: popular posts, and a line asking for a place. */
  noLocation: boolean;
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const cell = Math.floor((width - GRID_PAD * 2) / 3);
  // Local: nearby posts first, then popular ones from everywhere so the page is never
  // nearly empty. Worldwide: `near` stays empty and everything is in `popular`.
  const [near, setNear] = useState<DeckCard[]>([]);
  const [popular, setPopular] = useState<DeckCard[] | null>(null);
  const [nearFailed, setNearFailed] = useState(false);
  // Report 137: Trending carries on as you scroll, a page at a time, until there's no more.
  const [moreLoading, setMoreLoading] = useState(false);
  const [allShown, setAllShown] = useState(false);
  const fetchingMore = useRef(false);
  const liked = useMyLikes([...near, ...(popular ?? [])].map((p) => p.id));
  const hideCounts = useHideOthersLikeCounts();
  const tileState = useMemo(() => ({ liked, hideCounts }), [liked, hideCounts]);
  // #110: interest bubbles above Trending.
  const [interests, setInterests] = useState<ExploreInterest[]>([]);
  // On focus, so coming back from editing them shows the change.
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void getExploreInterests(12)
        .then((rows) => alive && setInterests(rows))
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, []),
  );

  useEffect(() => {
    let active = true;
    (async () => {
      let nearRows: DeckCard[] = [];
      let failed = false;
      if (local) {
        try {
          nearRows = await getLocalTrending(TRENDING_COUNT);
        } catch {
          failed = true;
        }
      }
      let rest: DeckCard[] = [];
      let done = false;
      try {
        // Nearby ones already on screen aren't repeated below them.
        const batch = await fetchDiscover(TRENDING_COUNT, nearRows.map((p) => p.id));
        done = batch.length < TRENDING_COUNT;
        // Thumbnail-only: the discover grid never renders full-bleed media or carousels.
        rest = await resolveThumbMedia(batch);
      } catch {
        /* show whatever nearby returned */
      }
      if (!active) return;
      setNear(nearRows);
      setNearFailed(failed);
      setPopular(rest);
      setAllShown(done);
    })();
    return () => {
      active = false;
    };
  }, [local]);

  const loadMore = async () => {
    if (fetchingMore.current || allShown || popular === null) return;
    fetchingMore.current = true;
    setMoreLoading(true);
    try {
      const shownIds = [...near, ...popular].map((p) => p.id);
      const batch = await fetchDiscover(TRENDING_COUNT, shownIds);
      const have = new Set(shownIds);
      const fresh = (await resolveThumbMedia(batch)).filter((p) => !have.has(p.id));
      setPopular((prev) => [...(prev ?? []), ...fresh]);
      if (batch.length < TRENDING_COUNT) setAllShown(true);
    } catch {
      // No signal: try again on the next scroll.
    } finally {
      fetchingMore.current = false;
      setMoreLoading(false);
    }
  };

  if (popular === null) {
    return (
      <View style={styles.discoverLoading}>
        <ActivityIndicator color={theme.textSecondary} />
      </View>
    );
  }
  if (near.length === 0 && popular.length === 0) {
    return <EmptyState icon="images-outline" text="Nothing to discover yet — be the first to post!" />;
  }

  const tile = (item: DeckCard) => (
    <Pressable
      key={item.id}
      onPress={() => router.push(`/post/${item.id}`)}
      style={{ width: cell, height: cell, padding: TILE_GAP / 2 }}>
      <Image source={mediaSource(item.thumbnail_url)} style={styles.gridImg} contentFit="cover" recyclingKey={item.id} />
      {item.media_type === 'video' ? (
        <View style={styles.playBadge}>
          <Ionicons name="play" size={12} color="#fff" />
        </View>
      ) : null}
      {liked.has(item.id) ? <LikedBadge /> : null}
      <LikeCountBadge count={item.like_count} hidden={hideCounts} />
    </Pressable>
  );
  const heading = (icon: 'trending-up' | 'flame-outline', text: string) => (
    <View style={styles.trendHead}>
      <Ionicons name={icon} size={18} color={BRAND.accent} />
      <ThemedText type="smallBold" style={styles.trendTitle}>
        {text}
      </ThemedText>
    </View>
  );

  return (
    <FlatList
      data={popular}
      // Redraw tiles when hearts or the hide-counts setting arrive after the posts.
      extraData={tileState}
      key="discover"
      numColumns={3}
      keyExtractor={(p) => p.id}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: bottomInset + 16, paddingHorizontal: GRID_PAD }}
      ListHeaderComponent={
        <View>
          {showInterests && interests.length > 0 ? (
            <ScrollViewH>
              {interests.map((it) => (
                <Pressable
                  key={it.name}
                  onPress={() => router.push({ pathname: '/tag/[name]', params: { name: it.name } })}
                  accessibilityRole="button"
                  accessibilityLabel={`${it.name}, ${it.post_count} posts`}
                  style={styles.bubble}>
                  <View style={[styles.bubbleRing, { borderColor: BRAND.accent }]}>
                    {it.thumb ? (
                      <Image source={mediaSource(it.thumb)} style={styles.bubbleImg} contentFit="cover" />
                    ) : (
                      <View style={[styles.bubbleImg, { backgroundColor: theme.backgroundElement }]} />
                    )}
                  </View>
                  <ThemedText type="small" numberOfLines={1} style={styles.bubbleLabel}>
                    {it.name.replace(/^\w/, (c) => c.toUpperCase())}
                  </ThemedText>
                </Pressable>
              ))}
              <Pressable
                onPress={() => router.push('/interests')}
                accessibilityRole="button"
                accessibilityLabel="Edit your interests"
                style={styles.bubble}>
                <View style={[styles.bubbleRing, styles.bubbleEdit, { borderColor: theme.textSecondary }]}>
                  <Ionicons name="pencil" size={22} color={theme.textSecondary} />
                </View>
                <ThemedText type="small" numberOfLines={1} style={styles.bubbleLabel}>
                  Edit
                </ThemedText>
              </Pressable>
            </ScrollViewH>
          ) : null}
          {near.length > 0 ? (
            <>
              {heading('trending-up', 'Trending near you')}
              {/* At most TRENDING_COUNT tiles, so drawing them all at once is fine. */}
              <View style={styles.nearGrid}>{near.map(tile)}</View>
              {popular.length > 0 ? heading('flame-outline', 'Popular on Phixr') : null}
            </>
          ) : (
            heading('trending-up', 'Trending on Phixr')
          )}
          {noLocation ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.trendNote}>
              Set your location to see what&apos;s near you. Here&apos;s what&apos;s popular for now.
            </ThemedText>
          ) : null}
          {local && near.length === 0 && !nearFailed ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.trendNote}>
              Nothing posted near here yet, so here&apos;s what&apos;s popular everywhere.
            </ThemedText>
          ) : null}
        </View>
      }
      renderItem={({ item }) => tile(item)}
      onEndReachedThreshold={1.5}
      onEndReached={() => void loadMore()}
      ListFooterComponent={
        moreLoading ? (
          <ActivityIndicator color={theme.textSecondary} style={styles.moreSpinner} />
        ) : allShown && popular.length > 0 ? (
          <ThemedText type="small" themeColor="textSecondary" style={styles.allShown}>
            You&apos;re all caught up.
          </ThemedText>
        ) : null
      }
    />
  );
}

function EmptyState({ icon, text }: { icon: keyof typeof Ionicons.glyphMap; text: string }) {
  const theme = useTheme();
  return (
    <View style={styles.center}>
      <Ionicons name={icon} size={40} color={theme.textSecondary} />
      <ThemedText type="default" themeColor="textSecondary" style={{ textAlign: 'center', paddingHorizontal: 32 }}>
        {text}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  heroRow: { flexDirection: 'row', alignItems: 'flex-start' },
  moreSpinner: { marginVertical: 16 },
  allShown: { textAlign: 'center', marginVertical: 16 },
  hero: { flex: 1, paddingHorizontal: 14, paddingTop: 6, gap: 2 },
  heroMessages: { marginTop: 12, marginRight: 14 },
  heroTitle: { fontSize: 26, lineHeight: 32 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, margin: 12, marginBottom: 8 },
  cancel: { paddingVertical: 6 },
  // Shared with the Change location sheet, which stacks it in a column: no flex here.
  searchBarGrow: { flex: 1 },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    height: 42,
    borderRadius: 12,
    borderWidth: 1,
  },
  bubbles: { gap: 14, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 4 },
  bubble: { alignItems: 'center', width: 70, gap: 4 },
  bubbleRing: { width: 66, height: 66, borderRadius: 33, borderWidth: 2, padding: 2 },
  bubbleEdit: { borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' },
  bubbleImg: { width: '100%', height: '100%', borderRadius: 31 },
  bubbleLabel: { fontSize: 12, lineHeight: 16 },
  trendHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingTop: 14, paddingBottom: 8 },
  trendTitle: { fontSize: 16, lineHeight: 22 },
  nearGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  trendNote: { paddingHorizontal: 10, paddingBottom: 8 },
  input: { flex: 1, fontSize: 15, paddingVertical: 0 },
  toggles: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, marginBottom: 8 },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 16, paddingBottom: 8, alignItems: 'center' },
  filterChip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 },
  mapToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 'auto' },
  sponsoredWrap: { paddingHorizontal: 16, paddingBottom: 6, gap: 6 },
  sponsoredRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    padding: 10,
  },
  sponsoredInfo: { flex: 1, gap: 1 },
  sponsoredBadge: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 },
  toggle: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingTop: 12, paddingBottom: 6 },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  acctRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  acctAvatar: { width: 44, height: 44, borderRadius: 22 },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  followBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8, borderWidth: 1, minWidth: 84, alignItems: 'center' },
  tagRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  tagIcon: { width: 40, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  discoverLoading: { padding: 48, alignItems: 'center' },
  // #110: square tiles with softer corners.
  gridImg: { flex: 1, borderRadius: 10, backgroundColor: '#222' },
  gridLocBadge: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    // Leaves room for the like count in the other corner.
    maxWidth: '58%',
  },
  gridLocText: { color: '#fff', fontSize: 9 },
  venueCard: {
    marginHorizontal: 12,
    marginTop: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 10,
    gap: 8,
  },
  venueHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  venueTitle: { flex: 1, minWidth: 0 },
  venueNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  venueBizBadge: {
    backgroundColor: 'rgba(245, 81, 14, 0.12)',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  venueBizText: { color: BRAND.accent, fontSize: 9, fontWeight: '700' },
  venueThumbs: { flexDirection: 'row', gap: 4 },
  venueThumbWrap: { flex: 1, aspectRatio: 1, borderRadius: 8, overflow: 'hidden' },
  venueThumb: { width: '100%', height: '100%' },
  venueMore: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBadge: { position: 'absolute', top: 6, right: 6, backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 999, padding: 3 },
  related: {},
  reloc: { marginHorizontal: 12, marginBottom: 8, padding: 10, borderRadius: 10, borderWidth: 1, gap: 8 },
  relocRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  radii: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  chip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1 },
  sheetOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'flex-start' },
  sheetBackdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)' },
  sheet: { borderBottomLeftRadius: 18, borderBottomRightRadius: 18, borderWidth: 1, borderTopWidth: 0, padding: 16, paddingBottom: 12 },
  sheetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
});
