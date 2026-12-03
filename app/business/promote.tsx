import { Ionicons } from '@expo/vector-icons';
import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { BusinessOnly } from '@/components/business-only';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { TextField } from '@/components/ui/text-field';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { getMyPlaces, type BusinessPlace } from '@/lib/business-places';
import { confirm, notify } from '@/lib/confirm';
import { buySponsorship, getSponsorPrices, iapAvailable } from '@/lib/iap';
import {
  cleanWord,
  createSponsorOrder,
  formatPence,
  getMaxWeeks,
  getMySponsorships,
  getWebPrices,
  SPONSOR_AREAS,
  SUGGESTED_WORDS,
  type Sponsorship,
} from '@/lib/sponsor';
import { useRefresh } from '@/lib/use-refresh';

/**
 * Promote on the map (Saj, 3 December). A business picks one of its verified places,
 * how far around it to show (1/5/10/25 miles), the searches that bring it up, and how
 * many weeks, then pays in the app (Apple / Google). It shows as "Sponsored" only to
 * people inside that area. Below: its spots and how they're doing.
 */
export default function PromoteScreen() {
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: 'Promote on the map' }} />
      <BusinessOnly feature="Promotions">
        <Promote />
      </BusinessOnly>
    </>
  );
}

function Promote() {
  const theme = useTheme();
  const [places, setPlaces] = useState<BusinessPlace[] | null>(null);
  const [spots, setSpots] = useState<Sponsorship[]>([]);
  const [storePrices, setStorePrices] = useState<Record<number, string>>({});
  const [webPrices, setWebPrices] = useState<Record<number, number>>({});
  const [canBuy, setCanBuy] = useState<boolean | null>(null);
  const [maxWeeks, setMaxWeeks] = useState(4);
  // When the spots were last loaded, for "N days left".
  const [loadedAt, setLoadedAt] = useState(0);

  const [venueId, setVenueId] = useState<string | null>(null);
  const [area, setArea] = useState<number>(5);
  const [words, setWords] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [weeks, setWeeks] = useState(1);
  const [buying, setBuying] = useState(false);

  const load = useCallback(async () => {
    const [ps, ss, wp, mw] = await Promise.all([
      getMyPlaces().catch(() => [] as BusinessPlace[]),
      getMySponsorships().catch(() => [] as Sponsorship[]),
      getWebPrices().catch(() => ({})),
      getMaxWeeks().catch(() => 4),
    ]);
    const verified = ps.filter((p) => p.source === 'claim' && p.status === 'approved');
    setPlaces(verified);
    setVenueId((cur) => cur ?? verified[0]?.id ?? null);
    setSpots(ss);
    setLoadedAt(Date.now());
    setWebPrices(wp);
    setMaxWeeks(mw);
    const ok = await iapAvailable().catch(() => false);
    setCanBuy(ok);
    if (ok) setStorePrices(await getSponsorPrices().catch(() => ({})));
  }, []);
  const refresh = useRefresh(load);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // On Android the buyer picks the number of weeks in Google's own sheet; the app can't
  // set it, so it's one week per purchase there and buying again adds a week.
  const weekChoices = useMemo(
    () => (Platform.OS === 'ios' ? Array.from({ length: maxWeeks }, (_, i) => i + 1) : [1]),
    [maxWeeks],
  );

  const priceFor = (a: number) => storePrices[a] ?? (webPrices[a] ? formatPence(webPrices[a]) : '');

  const addTyped = () => {
    const w = cleanWord(typed);
    if (w && !words.includes(w) && words.length < 8) setWords([...words, w]);
    setTyped('');
  };
  const toggleWord = (w: string) =>
    setWords((cur) => (cur.includes(w) ? cur.filter((x) => x !== w) : cur.length < 8 ? [...cur, w] : cur));

  const buy = async () => {
    if (!venueId) return;
    const place = places?.find((p) => p.id === venueId);
    const ok = await confirm(
      'Promote on the map?',
      `${place?.name ?? 'Your place'} shows as Sponsored to people within ${area} mile${area === 1 ? '' : 's'}` +
        `${words.length ? ` searching ${words.join(', ')}` : ''}, for ${weeks} week${weeks === 1 ? '' : 's'}.`,
      'Continue',
      false,
    );
    if (!ok) return;
    setBuying(true);
    try {
      const order = await createSponsorOrder(venueId, area, weeks, words, Platform.OS === 'ios' ? 'apple' : 'google');
      await buySponsorship(order.order_id, area, weeks);
      notify('You’re on the map', 'Your sponsored spot is live. Its numbers show below.');
      await load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (!/cancel/i.test(msg)) notify('Couldn’t finish', msg || 'Please try again.');
    } finally {
      setBuying(false);
    }
  };

  if (places === null) {
    return (
      <ThemedView style={styles.center}>
        <ActivityIndicator color={theme.textSecondary} />
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.fill}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refresh.refreshing} onRefresh={refresh.onRefresh} />}>
        <ThemedText type="small" themeColor="textSecondary">
          Show your place as Sponsored on the map and at the top of searches, to people near it. At most 2
          sponsored places show at once, so it never gets crowded.
        </ThemedText>

        {places.length === 0 ? (
          <View style={[styles.card, { borderColor: theme.border }]}>
            <ThemedText type="smallBold">Verify a place first</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Only a place you’ve verified can be promoted. Add or claim one in Business tools → Your places.
            </ThemedText>
          </View>
        ) : (
          <>
            <Section title="Your place">
              <View style={styles.chips}>
                {places.map((p) => (
                  <Chip key={p.id} label={p.name} selected={venueId === p.id} onPress={() => setVenueId(p.id)} />
                ))}
              </View>
            </Section>

            <Section title="Show to people within" hint="Around your place only. Price per week.">
              <View style={styles.chips}>
                {SPONSOR_AREAS.map((a) => (
                  <Chip
                    key={a}
                    label={`${a} mi${priceFor(a) ? ` · ${priceFor(a)}` : ''}`}
                    selected={area === a}
                    onPress={() => setArea(a)}
                  />
                ))}
              </View>
            </Section>

            <Section
              title="When they search"
              hint="Your place comes up for these words, its name and its type. Up to 8.">
              <View style={styles.chips}>
                {[...new Set([...words, ...SUGGESTED_WORDS])].map((w) => (
                  <Chip key={w} label={w} selected={words.includes(w)} onPress={() => toggleWord(w)} />
                ))}
              </View>
              <TextField
                label="Add your own"
                placeholder="halal, vegan, open late…"
                value={typed}
                onChangeText={setTyped}
                onSubmitEditing={addTyped}
                returnKeyType="done"
                autoCapitalize="none"
              />
            </Section>

            <Section
              title="How long"
              hint={Platform.OS === 'ios' ? undefined : 'One week at a time. Buy again to add another week.'}>
              <View style={styles.chips}>
                {weekChoices.map((n) => (
                  <Chip key={n} label={`${n} week${n === 1 ? '' : 's'}`} selected={weeks === n} onPress={() => setWeeks(n)} />
                ))}
              </View>
            </Section>

            {canBuy === false ? (
              <View style={[styles.card, { borderColor: theme.border }]}>
                <ThemedText type="small" themeColor="textSecondary">
                  Buying in the app isn’t switched on yet. Check back soon.
                </ThemedText>
              </View>
            ) : (
              <Button
                title={priceFor(area) ? `Buy for ${priceFor(area)}${weeks > 1 ? ` × ${weeks}` : ''}` : 'Buy'}
                onPress={() => void buy()}
                loading={buying || canBuy === null}
                disabled={!venueId}
              />
            )}
          </>
        )}

        <Section title="Your sponsored spots">
          {spots.length === 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              None yet.
            </ThemedText>
          ) : (
            spots.map((s) => <SpotRow key={s.id} spot={s} now={loadedAt} />)
          )}
        </Section>
      </ScrollView>
    </ThemedView>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">{title}</ThemedText>
      {hint ? (
        <ThemedText type="small" themeColor="textSecondary">
          {hint}
        </ThemedText>
      ) : null}
      {children}
    </View>
  );
}

function SpotRow({ spot, now }: { spot: Sponsorship; now: number }) {
  const theme = useTheme();
  const end = new Date(spot.ends_at);
  const start = new Date(spot.starts_at);
  const days = Math.max(0, Math.ceil((end.getTime() - now) / 86_400_000));
  const status =
    spot.state === 'running'
      ? `Running · ${days} day${days === 1 ? '' : 's'} left`
      : spot.state === 'scheduled'
        ? `Starts ${start.toLocaleDateString()}`
        : `Ended ${end.toLocaleDateString()}`;
  return (
    <View style={[styles.card, { borderColor: theme.border }]}>
      <View style={styles.rowTop}>
        <ThemedText type="smallBold" style={{ flex: 1 }} numberOfLines={1}>
          {spot.venue_name}
          {spot.radius_miles ? ` · ${spot.radius_miles} mi` : ''}
        </ThemedText>
        <ThemedText type="small" style={{ color: spot.state === 'running' ? BRAND.accent : theme.textSecondary }}>
          {status}
        </ThemedText>
      </View>
      {spot.keywords.length ? (
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {spot.keywords.join(', ')}
        </ThemedText>
      ) : null}
      <View style={styles.stats}>
        <Stat icon="eye-outline" value={spot.impressions} label="saw it" />
        <Stat icon="hand-left-outline" value={spot.clicks} label="tapped" />
      </View>
    </View>
  );
}

function Stat({ icon, value, label }: { icon: keyof typeof Ionicons.glyphMap; value: number; label: string }) {
  const theme = useTheme();
  return (
    <View style={styles.stat}>
      <Ionicons name={icon} size={14} color={theme.textSecondary} />
      <ThemedText type="small">
        {value.toLocaleString()} {label}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 16, gap: 18, paddingBottom: 48 },
  section: { gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stats: { flexDirection: 'row', gap: 16 },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
