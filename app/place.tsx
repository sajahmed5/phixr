import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { NameWithTick } from '@/components/ui/tick';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { KIND_LINE, type PlaceKind } from '@/lib/business-places';
import { getVenueBusiness, recordBusinessInsight, type VenueBusiness } from '@/lib/business';
import { confirm, notify } from '@/lib/confirm';
import { decodeCell } from '@/lib/location';
import { mediaSource, signMediaPaths } from '@/lib/media';
import { getPlacePosts, type PlacePost } from '@/lib/places';
import { followUser, getProfileOverview, unfollowUser, type ProfileOverview } from '@/lib/profile';
import { supabase } from '@/lib/supabase';

/** Enough for any place today; the filters count what's loaded. */
const PAGE_LIMIT = 200;

type Spot = { lat: number; lon: number; exact: boolean; isBusiness: boolean; category: string | null; kind?: PlaceKind | null };
type Filter = 'all' | 'business' | 'customers';

function prettyCategory(c: string | null): string | null {
  return c ? c.replace(/_/g, ' ').replace(/^\w/, (ch) => ch.toUpperCase()) : null;
}

/**
 * Place page (27 Nov, Saj: "I click on the location, and I think, let me take my
 * dog there"). Every public picture from one place, a small map and Directions.
 *
 * Two kinds of place:
 *   - a VENUE: exact. Directions go to the door.
 *   - an AREA: a post's coarse location cell (~5km). The pin sits at the cell
 *     centre and Directions go to the area, never to where anyone stood — the
 *     app never stores that.
 *
 * #111 (29 Nov): a venue a business has claimed doubles as that business's page —
 * the map is the cover, their avatar and Follow sit on it, and one grid filters
 * All / From them / Customers. Only public, approved posts ever show here.
 * Optional params from the map card: `liked` (0–100) and `dist` ("3.6 mi").
 */
export default function PlacePage() {
  const { venue, cell, label, liked, dist } = useLocalSearchParams<{
    venue?: string;
    cell?: string;
    label?: string;
    liked?: string;
    dist?: string;
  }>();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tile = Math.floor((width - 4) / 3);

  const [posts, setPosts] = useState<(PlacePost & { signed: string })[] | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [biz, setBiz] = useState<VenueBusiness | null>(null);
  const [owner, setOwner] = useState<ProfileOverview | null>(null);
  const [following, setFollowing] = useState<'pending' | 'accepted' | null>(null);
  const [followBusy, setFollowBusy] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const title = label || 'This place';

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        if (venue) {
          // venues are readable by any signed-in user (public places).
          const { data } = await supabase
            .from('venues')
            .select('lat, lon, category, place_kind')
            .eq('id', venue)
            .maybeSingle();
          const { count } = await supabase
            .from('business_venues')
            .select('venue_id', { count: 'exact', head: true })
            .eq('venue_id', venue)
            .eq('verified', true);
          const v = data as {
            lat: number | null;
            lon: number | null;
            category: string | null;
            place_kind: PlaceKind | null;
          } | null;
          if (live && v?.lat != null && v?.lon != null) {
            // A part of a venue (Stage 3: venue + fine cell) — directions go to
            // that part of the park, not the park's single point.
            const part = cell ? decodeCell(cell) : null;
            setSpot({ ...(part ?? { lat: v.lat, lon: v.lon }), exact: true, isBusiness: (count ?? 0) > 0, category: v.category, kind: v.place_kind });
          }
          // The verified business behind this place, if any (whole venue only —
          // a part of a park isn't a business page).
          if (!cell) {
            void getVenueBusiness(venue)
              .then(async (b) => {
                if (!live || !b) return;
                setBiz(b);
                recordBusinessInsight(b.business_id, 'profile_view');
                const o = await getProfileOverview(b.handle).catch(() => null);
                if (live && o) {
                  setOwner(o);
                  setFollowing(o.follow_status);
                }
              })
              .catch(() => {});
          }
        } else if (cell) {
          const c = decodeCell(cell);
          if (live && c) setSpot({ ...c, exact: false, isBusiness: false, category: null });
        }
        const rows = await getPlacePosts({ venueId: venue, cell }, PAGE_LIMIT);
        const signed = await signMediaPaths(rows.map((r) => r.thumbnail_url));
        if (live) setPosts(rows.map((r) => ({ ...r, signed: signed.get(r.thumbnail_url) ?? r.thumbnail_url })));
      } catch {
        if (live) setPosts([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [venue, cell]);

  const all = useMemo(() => posts ?? [], [posts]);
  const fromThem = useMemo(() => (biz ? all.filter((p) => p.user_id === biz.business_id) : []), [all, biz]);
  const customers = useMemo(() => (biz ? all.filter((p) => p.user_id !== biz.business_id) : all), [all, biz]);
  const shown = !biz || filter === 'all' ? all : filter === 'business' ? fromThem : customers;

  const people = new Set(all.map((p) => p.user_id)).size;
  const count = all.length;
  const countText = count >= PAGE_LIMIT ? `${PAGE_LIMIT}+` : String(count);

  const directions = () => {
    if (!spot) return;
    const url = Platform.select({
      ios: `http://maps.apple.com/?daddr=${spot.lat},${spot.lon}&q=${encodeURIComponent(title)}`,
      default: `https://www.google.com/maps/dir/?api=1&destination=${spot.lat},${spot.lon}`,
    });
    void Linking.openURL(url!);
  };

  const toggleFollow = async () => {
    if (!owner || followBusy) return;
    if (following) {
      const ok = await confirm(
        following === 'pending' ? 'Cancel follow request?' : `Unfollow ${biz?.display_name || owner.handle}?`,
        undefined,
        following === 'pending' ? 'Cancel request' : 'Unfollow',
      );
      if (!ok) return;
    }
    setFollowBusy(true);
    try {
      if (following) {
        await unfollowUser(owner.id);
        setFollowing(null);
      } else {
        setFollowing(await followUser(owner));
      }
    } catch {
      notify('Couldn’t update follow', 'Try again in a moment.');
    } finally {
      setFollowBusy(false);
    }
  };

  const kindLine = spot?.exact
    ? spot.isBusiness
      ? 'Business'
      : (prettyCategory(spot.category) ?? 'Place')
    : 'Area';

  const map = spot ? (
    <MapView
      style={StyleSheet.absoluteFill}
      initialRegion={{
        latitude: spot.lat,
        longitude: spot.lon,
        // An area is ~5km across — frame it all; a venue gets street zoom.
        latitudeDelta: spot.exact ? 0.01 : 0.08,
        longitudeDelta: spot.exact ? 0.01 : 0.08,
      }}
      scrollEnabled={false}
      zoomEnabled={false}
      rotateEnabled={false}
      pitchEnabled={false}
      toolbarEnabled={false}>
      <Marker coordinate={{ latitude: spot.lat, longitude: spot.lon }}>
        {spot.exact ? (
          <Ionicons name="location" size={30} color={BRAND.accent} />
        ) : (
          <View style={styles.areaDot} />
        )}
      </Marker>
    </MapView>
  ) : null;

  const openProfile = () => {
    if (biz) router.push(`/u/${biz.handle}`);
  };

  const followTitle = owner?.is_self
    ? 'Your profile'
    : following === 'accepted'
      ? 'Following'
      : following === 'pending'
        ? 'Requested'
        : 'Follow';

  const stats: { value: string; label: string }[] = [
    { value: countText, label: count === 1 ? 'photo' : 'photos' },
    { value: String(people), label: people === 1 ? 'person' : 'people' },
  ];
  if (liked) stats.push({ value: `${liked}%`, label: 'liked' });
  if (dist) stats.push({ value: dist, label: 'away' });

  const businessHeader = biz ? (
    <View>
      <View style={[styles.cover, { backgroundColor: theme.backgroundElement }]}>{map}</View>
      <View style={styles.bizHead}>
        <Pressable
          onPress={openProfile}
          accessibilityRole="button"
          accessibilityLabel={`Open ${biz.display_name || biz.handle}'s profile`}
          style={[styles.avatarRing, { backgroundColor: theme.background }]}>
          <Avatar uri={biz.avatar_url} name={biz.display_name} handle={biz.handle} size={80} />
        </Pressable>
        <ThemedText type="subtitle" numberOfLines={2} style={styles.center}>
          {title}
        </ThemedText>
        <NameWithTick handle={biz.handle} explain style={styles.bizLine}>
          <Pressable onPress={openProfile} hitSlop={6}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
              @{biz.handle}
              {prettyCategory(spot?.category ?? null) ? ` · ${prettyCategory(spot?.category ?? null)}` : ''}
            </ThemedText>
          </Pressable>
        </NameWithTick>
        {spot?.kind && KIND_LINE[spot.kind] ? (
          <ThemedText type="smallBold" style={styles.center}>
            {KIND_LINE[spot.kind]}
          </ThemedText>
        ) : null}

        {posts ? (
          <View style={styles.stats}>
            {stats.map((s) => (
              <View key={s.label} style={styles.stat}>
                <ThemedText type="smallBold">{s.value}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {s.label}
                </ThemedText>
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.actionRow}>
          <View style={styles.actionBtn}>
            <Button
              title={followTitle}
              variant={!owner?.is_self && !following ? 'primary' : 'secondary'}
              loading={followBusy}
              disabled={!owner}
              onPress={owner?.is_self ? openProfile : () => void toggleFollow()}
            />
          </View>
          <View style={styles.actionBtn}>
            <Button title="Directions" variant="secondary" onPress={directions} disabled={!spot} />
          </View>
        </View>
        {biz.menu_url || biz.booking_url ? (
          <View style={styles.actionRow}>
            {biz.menu_url ? (
              <View style={styles.actionBtn}>
                <Button
                  title="Menu"
                  variant="secondary"
                  onPress={() => {
                    recordBusinessInsight(biz.business_id, 'menu_click');
                    void Linking.openURL(biz.menu_url!);
                  }}
                />
              </View>
            ) : null}
            {biz.booking_url ? (
              <View style={styles.actionBtn}>
                <Button
                  title="Book"
                  variant="secondary"
                  onPress={() => {
                    recordBusinessInsight(biz.business_id, 'booking_click');
                    void Linking.openURL(biz.booking_url!);
                  }}
                />
              </View>
            ) : null}
          </View>
        ) : null}
        {biz.offers.slice(0, 2).map((o) => (
          <View key={o.id} style={[styles.offerPill, { borderColor: BRAND.accent }]}>
            <Ionicons name="pricetag" size={14} color={BRAND.accent} />
            <ThemedText type="small" numberOfLines={2} style={{ flexShrink: 1 }}>
              {o.title}
            </ThemedText>
          </View>
        ))}

        {posts ? (
          <View style={styles.filters}>
            {(
              [
                ['all', 'All', all.length],
                ['business', 'From them', fromThem.length],
                ['customers', 'Customers', customers.length],
              ] as const
            ).map(([key, text, n]) => {
              const on = filter === key;
              return (
                <Pressable
                  key={key}
                  onPress={() => setFilter(key)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  style={[
                    styles.filter,
                    { borderColor: on ? BRAND.accent : theme.border },
                    on && { backgroundColor: BRAND.accent },
                  ]}>
                  <ThemedText type="smallBold" style={{ color: on ? '#fff' : theme.textSecondary }}>
                    {text} {n}
                  </ThemedText>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>
    </View>
  ) : null;

  const plainHeader = (
    <View style={styles.head}>
      <View style={styles.titleRow}>
        <Ionicons name={spot?.isBusiness ? 'storefront' : 'location'} size={22} color={BRAND.accent} />
        <View style={{ flex: 1 }}>
          <ThemedText type="subtitle" numberOfLines={2}>
            {title}
          </ThemedText>
          {posts ? (
            <ThemedText type="small" themeColor="textSecondary">
              {kindLine} · {countText} picture{count === 1 ? '' : 's'} · {people}{' '}
              {people === 1 ? 'person' : 'people'}
            </ThemedText>
          ) : null}
        </View>
      </View>

      {spot ? <View style={[styles.mapBox, { borderColor: theme.border }]}>{map}</View> : null}

      {spot ? (
        <>
          <Button title="Directions" variant="secondary" onPress={directions} />
          {!spot.exact ? (
            <ThemedText type="small" themeColor="textSecondary">
              Directions go to the area. Exact spots are never stored, so the person who
              posted can&apos;t be located.
            </ThemedText>
          ) : null}
        </>
      ) : null}
    </View>
  );

  const emptyText =
    biz && filter === 'customers'
      ? 'No customer photos yet. Post one here and tag the place to be the first.'
      : biz && filter === 'business'
        ? `${biz.display_name || biz.handle} hasn’t posted here yet.`
        : 'No public pictures from here yet.';

  return (
    <ThemedView style={{ flex: 1 }}>
      <Stack.Screen options={{ headerShown: true, title }} />
      <FlatList
        data={shown}
        numColumns={3}
        keyExtractor={(p) => p.id}
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
        ListHeaderComponent={businessHeader ?? plainHeader}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => router.push(`/post/${item.id}`)}
            style={{ width: tile, height: tile, padding: 1 }}
            accessibilityRole="button"
            accessibilityLabel={`Open a picture from ${title}`}>
            <Image source={mediaSource(item.signed)} style={styles.gridImg} contentFit="cover" recyclingKey={item.id} />
            {item.media_type === 'video' ? (
              <View style={styles.playBadge}>
                <Ionicons name="play" size={12} color="#fff" />
              </View>
            ) : null}
          </Pressable>
        )}
        ListEmptyComponent={
          posts === null ? (
            <ActivityIndicator style={{ padding: 24 }} color={theme.textSecondary} />
          ) : (
            <ThemedText type="default" themeColor="textSecondary" style={styles.empty}>
              {emptyText}
            </ThemedText>
          )
        }
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  head: { padding: 14, gap: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mapBox: {
    height: 150,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  cover: { height: 150, overflow: 'hidden' },
  bizHead: { paddingHorizontal: 14, paddingBottom: 12, gap: 10, alignItems: 'stretch' },
  avatarRing: {
    alignSelf: 'center',
    marginTop: -44,
    padding: 4,
    borderRadius: 999,
  },
  center: { textAlign: 'center' },
  bizLine: { alignSelf: 'center' },
  stats: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 4 },
  stat: { alignItems: 'center', minWidth: 60 },
  actionRow: { flexDirection: 'row', gap: 8 },
  actionBtn: { flex: 1 },
  offerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignSelf: 'flex-start',
  },
  filters: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', paddingTop: 2 },
  filter: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  areaDot: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(245, 81, 14, 0.35)',
    borderWidth: 2,
    borderColor: '#fff',
  },
  gridImg: { flex: 1, borderRadius: 2, backgroundColor: '#222' },
  playBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 999,
    padding: 3,
  },
  empty: { textAlign: 'center', padding: 24 },
});
