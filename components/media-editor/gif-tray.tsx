import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { GifSearchError, searchGifs, type Gif } from '@/lib/giphy';
import { AppText, AppTextInput } from '@/components/ui/app-text';

const SEARCH_DEBOUNCE_MS = 400;

export type GifTrayColors = { text: string; muted: string; box: string };
const GRID_GAP = 4;
const GRID_PADDING = 8;
const DARK: GifTrayColors = { text: '#fff', muted: '#999', box: '#222' };

/**
 * The GIF tab of the sticker tray (video posts only). Search box + GIPHY results;
 * trending when the box is empty. Kept mounted while the Sticker tool is open so the
 * search, results and scroll survive switching tabs. "Powered by GIPHY" is required
 * attribution under GIPHY's API terms.
 */
export function GifTray({
  maxHeight,
  onPick,
  onSearchFocus,
  colors = DARK,
}: {
  maxHeight: number;
  onPick: (gif: Gif) => void;
  onSearchFocus?: () => void;
  /** Defaults to the editor's dark tray; the comment sheet passes its theme. */
  colors?: GifTrayColors;
}) {
  const [query, setQuery] = useState('');
  const [gifs, setGifs] = useState<Gif[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const run = useRef(0);
  // Three to a row of whatever it's shown in (a sheet is narrower than the screen).
  const [width, setWidth] = useState(0);
  const cellWidth = Math.floor((width - 2 * GRID_PADDING - 2 * GRID_GAP) / 3);

  useEffect(() => {
    const id = ++run.current;
    const t = setTimeout(
      async () => {
        setLoading(true);
        try {
          const rows = await searchGifs(query.trim());
          if (id !== run.current) return;
          setGifs(rows);
          setError(null);
        } catch (e) {
          if (id !== run.current) return;
          setGifs([]);
          setError(
            e instanceof GifSearchError && e.reason === 'not_configured'
              ? 'GIFs are coming soon.'
              : e instanceof Error
                ? e.message
                : 'Couldn’t load GIFs.',
          );
        } finally {
          if (id === run.current) setLoading(false);
        }
      },
      query ? SEARCH_DEBOUNCE_MS : 0,
    );
    return () => clearTimeout(t);
  }, [query]);

  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <View style={styles.searchRow}>
        <View style={[styles.searchBox, { backgroundColor: colors.box }]}>
          <Ionicons name="search" size={15} color={colors.muted} />
          <AppTextInput
            value={query}
            onChangeText={setQuery}
            onFocus={onSearchFocus}
            placeholder="Search GIFs"
            placeholderTextColor={colors.muted}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            style={[styles.input, { color: colors.text }]}
          />
          {query ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={16} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
        <AppText style={[styles.attribution, { color: colors.muted }]}>Powered by GIPHY</AppText>
      </View>
      <ScrollView style={{ maxHeight }} contentContainerStyle={styles.grid} keyboardShouldPersistTaps="handled">
        {gifs === null || (loading && gifs.length === 0) ? (
          <ActivityIndicator color={colors.muted} style={styles.status} />
        ) : error ? (
          <AppText style={[styles.statusText, { color: colors.muted }]}>{error}</AppText>
        ) : gifs.length === 0 ? (
          <AppText style={[styles.statusText, { color: colors.muted }]}>No GIFs for that — try another word.</AppText>
        ) : cellWidth <= 0 ? null : (
          gifs.map((g) => (
            <Pressable
              key={g.id}
              onPress={() => onPick(g)}
              accessibilityLabel={g.title || 'GIF'}
              style={[styles.cell, { width: cellWidth, height: cellWidth * 0.75, backgroundColor: colors.box }]}>
              <Image source={{ uri: g.url }} style={StyleSheet.absoluteFill} contentFit="cover" autoplay />
            </Pressable>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingTop: 10 },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#222',
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 36,
  },
  input: { flex: 1, color: '#fff', fontSize: 15, paddingVertical: 0 },
  attribution: { color: '#888', fontSize: 11, fontWeight: '600' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GRID_GAP, padding: GRID_PADDING },
  cell: { borderRadius: 6, overflow: 'hidden', backgroundColor: '#222' },
  status: { padding: 24, alignSelf: 'center' },
  statusText: { color: '#999', padding: 24, textAlign: 'center', width: '100%' },
});
