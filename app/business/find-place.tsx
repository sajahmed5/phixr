import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import MapView, { Marker } from 'react-native-maps';

import { BusinessOnly } from '@/components/business-only';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useTheme } from '@/hooks/use-theme';
import { claimPlace } from '@/lib/business';
import { notify } from '@/lib/confirm';
import { findPlaces, getCurrentCoords, hasLocationPermission, type NearbyPlace } from '@/lib/location';

const SEARCH_DEBOUNCE_MS = 400;
/** Where searches lean when we don't know where they are. Any town can be typed. */
const DEFAULT_CENTRE = { lat: 53.4808, lon: -2.2426 };

/** Find a listed place and say it's yours, or add one that isn't listed. */
export default function FindPlaceScreen() {
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: 'Find your place' }} />
      <BusinessOnly feature="Places">
        <FindPlace />
      </BusinessOnly>
    </>
  );
}

function FindPlace() {
  const theme = useTheme();
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ q: string; places: NearbyPlace[]; failed?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<NearbyPlace | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const centre = useRef(DEFAULT_CENTRE);

  // Lean towards where they are, but never ask for location just to search.
  useEffect(() => {
    void hasLocationPermission()
      .then((ok) => (ok ? getCurrentCoords() : null))
      .then((c) => {
        if (c) centre.current = c;
      });
  }, []);

  const q = query.trim();
  useEffect(() => {
    if (q.length < 2) return;
    let alive = true;
    const t = setTimeout(() => {
      findPlaces(centre.current.lat, centre.current.lon, q)
        .then((r) => alive && setFound({ q, places: r.filter((p) => p.provider_place_id) }))
        .catch(() => alive && setFound({ q, places: [], failed: true }));
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, attempt]);

  const failed = q.length >= 2 && found?.q === q && !!found.failed;
  const places = q.length >= 2 && found?.q === q ? found.places : null;
  const searching = q.length >= 2 && !places;

  const claim = async () => {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await claimPlace({ provider: picked.provider ?? undefined, provider_place_id: picked.provider_place_id! });
      notify('Sent for checking', `We’ll tell you when ${picked.name} is checked.`);
      router.back();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  if (picked) {
    return (
      <ThemedView style={styles.fill}>
        <ScrollView contentContainerStyle={styles.content}>
          <ThemedText type="subtitle">Is this your business?</ThemedText>
          <View style={[styles.map, { borderColor: theme.border }]}>
            <MapView
              style={StyleSheet.absoluteFill}
              initialRegion={{
                latitude: picked.lat,
                longitude: picked.lon,
                latitudeDelta: 0.006,
                longitudeDelta: 0.006,
              }}
              scrollEnabled={false}
              zoomEnabled={false}
              rotateEnabled={false}
              pitchEnabled={false}
              toolbarEnabled={false}>
              <Marker coordinate={{ latitude: picked.lat, longitude: picked.lon }} />
            </MapView>
          </View>
          <ThemedText type="default" style={styles.bold}>
            {picked.name}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {picked.address ?? ''}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            The Phixr team checks that it&apos;s yours before anything shows. We may ask for more.
          </ThemedText>
          {error ? <FormMessage tone="error">{error}</FormMessage> : null}
          <Button title="Yes, it’s mine" onPress={claim} loading={busy} />
          <Button
            title="No, go back"
            variant="secondary"
            disabled={busy}
            onPress={() => {
              setError(null);
              setPicked(null);
            }}
          />
        </ScrollView>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.fill}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <TextField
          label="Name, or name and postcode"
          placeholder="e.g. Corner Café M1 1AA"
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          maxLength={100}
        />
        {searching ? <ActivityIndicator color={theme.textSecondary} /> : null}
        {(places ?? []).map((p) => (
          <Pressable
            key={`${p.provider}:${p.provider_place_id}`}
            accessibilityRole="button"
            onPress={() => setPicked(p)}
            style={({ pressed }) => [styles.row, { borderColor: theme.border }, pressed && styles.pressed]}>
            <Ionicons name="location-outline" size={20} color={theme.textSecondary} />
            <View style={styles.rowText}>
              <ThemedText type="smallBold" numberOfLines={1}>
                {p.name}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                {p.address ?? ''}
              </ThemedText>
            </View>
            <Ionicons name="chevron-forward" size={18} color={theme.textSecondary} />
          </Pressable>
        ))}
        {failed ? (
          <>
            <FormMessage tone="error">Couldn’t search. Check your connection and try again.</FormMessage>
            <Button
              title="Try again"
              variant="secondary"
              onPress={() => {
                setFound(null);
                setAttempt((n) => n + 1);
              }}
            />
          </>
        ) : null}
        {places?.length === 0 && !failed ? (
          <ThemedText type="small" themeColor="textSecondary">
            Nothing found for “{q}”.
          </ThemedText>
        ) : null}
        <View style={[styles.add, { borderColor: theme.border }]}>
          <ThemedText type="smallBold">Can&apos;t find it?</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Add a new branch, an office or a place that isn&apos;t listed.
          </ThemedText>
          <Button title="Add my place" variant="outline" onPress={() => router.push('/business/add-place')} />
        </View>
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: 20, gap: 12, paddingBottom: 48 },
  bold: { fontWeight: '700' },
  map: { height: 200, borderRadius: 14, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
  },
  pressed: { opacity: 0.6 },
  rowText: { flex: 1, gap: 2 },
  add: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: 14, gap: 8, marginTop: 8 },
});
