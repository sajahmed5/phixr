import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ReportFab } from '@/components/report-issue';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { useTheme } from '@/hooks/use-theme';
import { findAreas, findPlaces, phixrPlaces, type NearbyPlace } from '@/lib/location';
import { AppTextInput } from '@/components/ui/app-text';

/** Where typed searches lean with no location: the middle of the UK. */
const ANYWHERE = { lat: 53.48, lon: -2.24 };

function distanceLabel(m: number | null): string | null {
  if (m == null) return null;
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

/**
 * Instagram-style location picker. Opens over the compose screen: shows nearby places by
 * default and text-searches (shop, restaurant, city, country) as you type, all biased to
 * the origin. Selecting one returns it to the caller, which stores only a coarse cell.
 */
export function LocationPicker({
  visible,
  origin,
  onClose,
  onSelect,
  only,
  searchHint,
  onlyNote,
}: {
  visible: boolean;
  origin: { lat: number; lon: number } | null;
  onClose: () => void;
  onSelect: (place: NearbyPlace) => void;
  /** Show only results that pass this (e.g. areas only, for under-18s). */
  only?: (place: NearbyPlace) => boolean;
  /** Shown when `only` leaves nothing to pick. */
  onlyNote?: string;
  /** Replaces the "turn on location" hint when the picker opens with no position. */
  searchHint?: string;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NearbyPlace[] | null>(null); // null = loading
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Fetch nearby on open, and re-query (debounced) as the search text changes.
  useEffect(() => {
    if (!visible) return;
    const q = query.trim();
    if (!origin && q.length < 2) return; // typed search only
    const near = origin ?? ANYWHERE;
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset to the loading state before the (debounced) fetch
    setResults(null);
    setFailed(false);
    const t = setTimeout(
      () => {
        void Promise.all([
          phixrPlaces(near.lat, near.lon, q || undefined),
          findPlaces(near.lat, near.lon, q || undefined),
          q ? findAreas(q) : Promise.resolve([]),
        ])
          .then(([ours, listed, areas]) => {
            if (active) setResults([...ours, ...listed, ...areas]);
          })
          .catch(() => {
            if (!active) return;
            setFailed(true);
            setResults([]);
          });
      },
      q ? 350 : 0,
    );
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [visible, origin, query, attempt]);

  const shown = results === null ? [] : only ? results.filter(only) : results;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <ThemedView style={styles.fill}>
        <View style={[styles.header, { paddingTop: insets.top + 10, borderBottomColor: theme.border }]}>
          <ThemedText type="subtitle">Add location</ThemedText>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={24} color={theme.text} />
          </Pressable>
        </View>

        <View style={[styles.searchWrap, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
          <Ionicons name="search" size={16} color={theme.textSecondary} />
          <AppTextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search places, cities, countries…"
            placeholderTextColor={theme.textSecondary}
            style={[styles.searchInput, { color: theme.text }]}
            autoCorrect={false}
            returnKeyType="search"
            autoFocus={false}
          />
          {query ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear">
              <Ionicons name="close-circle" size={16} color={theme.textSecondary} />
            </Pressable>
          ) : null}
        </View>

        {!origin && query.trim().length < 2 ? (
          <View style={styles.center}>
            <Ionicons name="search" size={36} color={theme.textSecondary} />
            <ThemedText type="small" themeColor="textSecondary" style={{ textAlign: 'center' }}>
              {searchHint ?? 'Search for a place, town or country. Turn on location to see what’s nearby.'}
            </ThemedText>
          </View>
        ) : failed ? (
          <View style={styles.center}>
            <ThemedText type="small" themeColor="textSecondary" style={{ textAlign: 'center' }}>
              Couldn’t search. Check your connection.
            </ThemedText>
            <Button title="Try again" variant="secondary" onPress={() => setAttempt((n) => n + 1)} />
          </View>
        ) : results === null ? (
          <View style={styles.center}>
            <ActivityIndicator color={theme.textSecondary} />
          </View>
        ) : shown.length === 0 ? (
          <View style={styles.center}>
            <Ionicons name="location-outline" size={36} color={theme.textSecondary} />
            <ThemedText type="small" themeColor="textSecondary" style={{ textAlign: 'center' }}>
              {only && results.length > 0 && onlyNote
                ? onlyNote
                : query
                  ? `No places found for “${query.trim()}”.`
                  : 'No places nearby.'}
            </ThemedText>
          </View>
        ) : (
          <FlatList
            data={shown}
            keyExtractor={(p, i) => `${p.name}-${p.lat}-${p.lon}-${i}`}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => {
              const dist = distanceLabel(item.distanceM);
              return (
                <Pressable
                  onPress={() => onSelect(item)}
                  style={({ pressed }) => [styles.row, { borderBottomColor: theme.border }, pressed && { opacity: 0.6 }]}
                  accessibilityRole="button">
                  <Ionicons name="location-outline" size={18} color={theme.textSecondary} />
                  <View style={styles.rowText}>
                    <ThemedText type="default" numberOfLines={1}>
                      {item.name}
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                      {[dist, item.address].filter(Boolean).join(' · ') || 'Tap to tag'}
                    </ThemedText>
                  </View>
                </Pressable>
              );
            }}
          />
        )}
      </ThemedView>
      {/* The sheet renders inside this modal's own window, so it just works here. */}
      <ReportFab />
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  searchWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, margin: 16, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  searchInput: { flex: 1, fontSize: 16, padding: 0 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  rowText: { flex: 1, gap: 2 },
});
