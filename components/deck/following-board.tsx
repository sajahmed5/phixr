import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Tick } from '@/components/ui/tick';
import { TAB_BAR_CLEARANCE } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import type { DeckCard } from '@/lib/deck';
import { mediaSource } from '@/lib/media';

const GAP = 4;
const PAD = 6;
/** Tile height ÷ width, clamped so one very tall or very wide photo can't dominate. */
const MIN_RATIO = 0.7;
const MAX_RATIO = 1.4;
const DEFAULT_RATIO = 1.25; // 4:5 until the real size is known

const clampRatio = (r: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, r));

/**
 * Following "Board" layout (report #103): posts from people you follow as a
 * two-column mosaic, each photo at its own shape, with who posted it on the tile.
 * Tapping a tile opens the post in a pop-up (owned by FollowingFeed).
 *
 * Tile shapes come from the thumbnails themselves (posts don't store a size), read
 * once per card. Placement is greedy (next tile → shorter column) in feed order,
 * so loading more never moves tiles already on screen.
 */
export function FollowingBoard({
  cards,
  header,
  footer,
  empty,
  refreshing,
  onRefresh,
  onEndReached,
  onOpen,
}: {
  cards: DeckCard[];
  header: ReactNode;
  footer: ReactNode;
  empty: ReactNode;
  refreshing: boolean;
  onRefresh: () => void;
  onEndReached: () => void;
  onOpen: (card: DeckCard) => void;
}) {
  const { width } = useWindowDimensions();
  const colW = Math.floor((width - PAD * 2 - GAP) / 2);
  const [ratios, setRatios] = useState<Record<string, number>>({});

  // Read each new thumbnail's real shape (cached to disk, so the tile draws it free).
  useEffect(() => {
    const todo = cards.filter((c) => ratios[c.id] === undefined);
    if (todo.length === 0) return;
    let alive = true;
    void Promise.all(
      todo.map(async (c): Promise<[string, number]> => {
        const src = mediaSource(c.thumbnail_url);
        if (!src) return [c.id, DEFAULT_RATIO];
        try {
          const ref = await Image.loadAsync(src);
          const r = ref.width > 0 ? ref.height / ref.width : DEFAULT_RATIO;
          ref.release();
          return [c.id, clampRatio(r)];
        } catch {
          return [c.id, DEFAULT_RATIO];
        }
      }),
    ).then((pairs) => {
      if (alive) setRatios((prev) => ({ ...prev, ...Object.fromEntries(pairs) }));
    });
    return () => {
      alive = false;
    };
  }, [cards, ratios]);

  // Wait for the first screenful's shapes so tiles don't jump on first paint.
  const ready = cards.slice(0, 8).every((c) => ratios[c.id] !== undefined);

  const columns = useMemo(() => {
    const cols: { card: DeckCard; h: number }[][] = [[], []];
    const heights = [0, 0];
    for (const card of cards) {
      const h = Math.round(colW * (ratios[card.id] ?? DEFAULT_RATIO));
      const i = heights[0] <= heights[1] ? 0 : 1;
      cols[i].push({ card, h });
      heights[i] += h + GAP;
    }
    return cols;
  }, [cards, ratios, colW]);

  return (
    <ScrollView
      contentContainerStyle={{ paddingBottom: TAB_BAR_CLEARANCE }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      scrollEventThrottle={64}
      onScroll={(e) => {
        const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
        if (contentOffset.y + layoutMeasurement.height > contentSize.height - layoutMeasurement.height * 0.8) {
          onEndReached();
        }
      }}>
      {header}
      {cards.length === 0 ? (
        empty
      ) : !ready ? (
        <ActivityIndicator style={{ padding: 24 }} />
      ) : (
        <View style={styles.cols}>
          {columns.map((col, i) => (
            <View key={i} style={{ width: colW, gap: GAP }}>
              {col.map(({ card, h }) => (
                <BoardTile key={card.id} card={card} width={colW} height={h} onOpen={() => onOpen(card)} />
              ))}
            </View>
          ))}
        </View>
      )}
      {cards.length > 0 ? footer : null}
    </ScrollView>
  );
}

function BoardTile({
  card,
  width,
  height,
  onOpen,
}: {
  card: DeckCard;
  width: number;
  height: number;
  onOpen: () => void;
}) {
  const theme = useTheme();
  const name = card.poster_display_name || card.poster_handle;
  return (
    <Pressable
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={`Open ${name}'s post${card.caption ? `: ${card.caption}` : ''}`}
      style={({ pressed }) => [
        styles.tile,
        { width, height, backgroundColor: theme.backgroundElement },
        pressed && { opacity: 0.85 },
      ]}>
      <Image
        source={mediaSource(card.thumbnail_url)}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        recyclingKey={card.id}
        // Sensitive (6B): never shown plainly on a tile; the pop-up has the cover.
        blurRadius={card.sensitive ? 40 : 0}
        accessibilityLabel={card.alt_text ?? undefined}
      />
      {card.sensitive ? (
        <View style={styles.sensitive}>
          <Ionicons name="eye-off-outline" size={22} color="#fff" />
        </View>
      ) : null}
      {card.media_type === 'video' || (card.media_count ?? 1) > 1 ? (
        <View style={styles.kind}>
          <Ionicons name={card.media_type === 'video' ? 'play' : 'copy-outline'} size={12} color="#fff" />
        </View>
      ) : null}
      <View style={styles.who}>
        <Avatar uri={card.poster_avatar_url} name={card.poster_display_name} handle={card.poster_handle} size={18} />
        <ThemedText type="small" numberOfLines={1} style={styles.whoText}>
          {name}
        </ThemedText>
        <Tick handle={card.poster_handle} size={12} disc />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  cols: { flexDirection: 'row', gap: GAP, paddingHorizontal: PAD, paddingTop: PAD },
  tile: { borderRadius: 10, overflow: 'hidden' },
  sensitive: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  kind: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 999,
    padding: 4,
  },
  who: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    maxWidth: '85%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 999,
    paddingLeft: 2,
    paddingRight: 8,
    paddingVertical: 2,
  },
  whoText: { color: '#fff', fontSize: 12, lineHeight: 16, flexShrink: 1 },
});
