import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useIsFocused, useRouter } from 'expo-router';
import { VideoView, type VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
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
import { BRAND, TAB_BAR_CLEARANCE } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useBoardPlayers } from '@/hooks/use-board-players';
import { pickPlaying, useAutoplayAllowed, type TileBox } from '@/lib/autoplay';
import { toggleFeedLike, totalLikes, type DeckCard } from '@/lib/deck';
import { formatCount } from '@/lib/format';
import { haptics } from '@/lib/haptics';
import { mediaSource } from '@/lib/media';

const GAP = 4;
const PAD = 6;
/** Tile height ÷ width, clamped so one very tall or very wide photo can't dominate. */
const MIN_RATIO = 0.7;
const MAX_RATIO = 1.4;
const DEFAULT_RATIO = 1.25; // 4:5 until the real size is known

/** How long scrolling must have stopped before videos start. */
const SETTLE_MS = 200;
const NONE: string[] = [];

/** Two taps closer together than this are a double tap (a like), not an open. */
const DOUBLE_TAP_MS = 250;
/** This much of a tile must still be on screen to keep its sound. */
const HEARD = 0.5;

const clampRatio = (r: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, r));

/**
 * Following "Board" layout (report #103): posts from people you follow as a
 * two-column mosaic, each photo at its own shape, with who posted it on the tile.
 * Tapping a tile opens the post in a pop-up (owned by FollowingFeed).
 *
 * Tile shapes come from the thumbnails themselves (posts don't store a size), read
 * once per card. Placement is greedy (next tile → shorter column) in feed order,
 * so loading more never moves tiles already on screen.
 *
 * A couple of videos play in place, on mute (lib/autoplay picks them once scrolling
 * settles). Opening one hands its player to the pop-up, which carries on from there.
 *
 * On a tile: the speaker turns that tile's sound on (one at a time, off again once it's
 * scrolled away), the name opens their profile, the heart likes, the bubble opens the
 * comments, a double tap likes, and a single tap opens the post.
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
  onOpenComments,
  onLiked,
  openId,
  hideCounts,
}: {
  cards: DeckCard[];
  header: ReactNode;
  footer: ReactNode;
  empty: ReactNode;
  refreshing: boolean;
  onRefresh: () => void;
  onEndReached: () => void;
  /** `player` is the tile's own, when it was playing: the pop-up takes it over. */
  onOpen: (card: DeckCard, player: VideoPlayer | null) => void;
  onOpenComments: (card: DeckCard) => void;
  /** Told when a like changes (the list keeps the counts). */
  onLiked: (id: string, liked: boolean) => void;
  /** The post popped up over the Board, if any. */
  openId: string | null;
  /** The viewer has like counts switched off (Wellbeing). */
  hideCounts: boolean;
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

  // Where the videos are, so the ones on screen can play. Sensitive ones never do.
  const boxes = useMemo<TileBox[]>(() => {
    const out: TileBox[] = [];
    for (const col of columns) {
      let y = PAD;
      for (const { card, h } of col) {
        if (card.media_type === 'video' && !card.sensitive) out.push({ id: card.id, y, h });
        y += h + GAP;
      }
    }
    return out;
  }, [columns]);
  const view = useRef({ offset: 0, height: 0, boardY: 0 });
  const [onScreen, setOnScreen] = useState<string[]>([]);
  // The one tile with its sound on, while enough of it is still on screen.
  const [soundId, setSoundId] = useState<string | null>(null);
  const soundRef = useRef(soundId);
  useEffect(() => {
    soundRef.current = soundId;
  }, [soundId]);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const look = useCallback(() => {
    const { offset, height, boardY } = view.current;
    const top = offset - boardY;
    const bottom = top + height - TAB_BAR_CLEARANCE;
    const next = pickPlaying(boxes, top, bottom);
    setOnScreen((prev) => (prev.length === next.length && prev.every((id) => next.includes(id)) ? prev : next));
    const loud = boxes.find((b) => b.id === soundRef.current);
    if (loud && (Math.min(loud.y + loud.h, bottom) - Math.max(loud.y, top)) / loud.h < HEARD) setSoundId(null);
  }, [boxes]);
  // Once the finger and the scroll have stopped, so flicking past loads nothing.
  const lookSoon = useCallback(() => {
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(look, SETTLE_MS);
  }, [look]);
  useEffect(() => {
    lookSoon();
    return () => {
      if (settle.current) clearTimeout(settle.current);
    };
  }, [lookSoon]);

  const focused = useIsFocused();
  const allowed = useAutoplayAllowed();
  // A tile with its sound on plays even where videos don't start by themselves.
  const wanted = useMemo(() => {
    const auto = allowed ? onScreen : NONE;
    return soundId ? [soundId, ...auto.filter((id) => id !== soundId)].slice(0, 2) : auto;
  }, [allowed, onScreen, soundId]);
  const players = useBoardPlayers({
    cards,
    wanted,
    playing: focused && openId === null,
    openId,
    soundId,
  });
  const like = useCallback(
    async (card: DeckCard, want: boolean) => {
      if (!!card.my_feed_like === want) return;
      onLiked(card.id, want);
      try {
        const r = await toggleFeedLike(card.id);
        if (r.liked !== want) onLiked(card.id, r.liked);
      } catch {
        onLiked(card.id, !want); // back as it was
      }
    },
    [onLiked],
  );

  return (
    <ScrollView
      onLayout={(e) => {
        view.current.height = e.nativeEvent.layout.height;
        lookSoon();
      }}
      contentContainerStyle={{ paddingBottom: TAB_BAR_CLEARANCE }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      scrollEventThrottle={64}
      onScroll={(e) => {
        const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
        view.current.offset = contentOffset.y;
        view.current.height = layoutMeasurement.height;
        lookSoon();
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
        <View
          style={styles.cols}
          onLayout={(e) => {
            view.current.boardY = e.nativeEvent.layout.y;
            lookSoon();
          }}>
          {columns.map((col, i) => (
            <View key={i} style={{ width: colW, gap: GAP }}>
              {col.map(({ card, h }) => (
                <BoardTile
                  key={card.id}
                  card={card}
                  width={colW}
                  height={h}
                  player={players.onTile(card.id)}
                  hideCounts={hideCounts}
                  loud={soundId === card.id}
                  onOpen={() => {
                    setSoundId(null); // the pop-up decides its own sound
                    onOpen(card, players.playerFor(card.id));
                  }}
                  onSound={() => setSoundId((now) => (now === card.id ? null : card.id))}
                  onOpenComments={() => onOpenComments(card)}
                  onLike={(want) => void like(card, want)}
                />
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
  player,
  hideCounts,
  loud,
  onOpen,
  onSound,
  onOpenComments,
  onLike,
}: {
  card: DeckCard;
  width: number;
  height: number;
  /** Set while this tile's video plays here. */
  player: VideoPlayer | null;
  hideCounts: boolean;
  /** This tile's sound is on. */
  loud: boolean;
  onOpen: () => void;
  onSound: () => void;
  onOpenComments: () => void;
  /** true likes, false unlikes. */
  onLike: (want: boolean) => void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const likes = hideCounts ? null : totalLikes(card);
  const liked = !!card.my_feed_like;
  const name = card.poster_display_name || card.poster_handle;
  const video = card.media_type === 'video' && !card.sensitive;

  // One tap opens, once it's clear it wasn't the first of two; two taps like.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (pending.current) clearTimeout(pending.current);
    },
    [],
  );
  const [burst] = useState(() => new Animated.Value(0));
  const burstScale = useMemo(() => burst.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] }), [burst]);
  const tap = () => {
    if (pending.current) {
      clearTimeout(pending.current);
      pending.current = null;
      haptics.light();
      burst.setValue(0);
      Animated.sequence([
        Animated.spring(burst, { toValue: 1, useNativeDriver: true, speed: 30, bounciness: 12 }),
        Animated.timing(burst, { toValue: 0, duration: 250, delay: 250, useNativeDriver: true }),
      ]).start();
      onLike(true); // a double tap only ever likes
      return;
    }
    pending.current = setTimeout(() => {
      pending.current = null;
      onOpen();
    }, DOUBLE_TAP_MS);
  };

  return (
    <Pressable
      onPress={tap}
      accessibilityRole="button"
      accessibilityLabel={`Open ${name}'s post${card.caption ? `: ${card.caption}` : ''}`}
      accessibilityHint="Double tap twice quickly to like"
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
      {/* Over the still, which shows until the first frame. textureView: Android's default
          surface ignores the tile's rounded corners and the scroll. */}
      {player ? (
        <VideoView
          player={player}
          style={[StyleSheet.absoluteFill, styles.clear]}
          contentFit="cover"
          nativeControls={false}
          surfaceType="textureView"
          pointerEvents="none"
        />
      ) : null}
      {card.sensitive ? (
        <View style={styles.sensitive}>
          <Ionicons name="eye-off-outline" size={22} color="#fff" />
        </View>
      ) : null}
      <Animated.View
        pointerEvents="none"
        style={[styles.burst, { opacity: burst, transform: [{ scale: burstScale }] }]}>
        <Ionicons name="heart" size={64} color={BRAND.accent} />
      </Animated.View>
      {video ? (
        <Pressable
          onPress={onSound}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={loud ? 'Turn sound off' : 'Play with sound'}
          style={styles.kind}>
          <Ionicons name={loud ? 'volume-high' : player ? 'volume-mute' : 'play'} size={14} color="#fff" />
        </Pressable>
      ) : (card.media_count ?? 1) > 1 ? (
        <View style={styles.kind} pointerEvents="none">
          <Ionicons name="copy-outline" size={14} color="#fff" />
        </View>
      ) : null}
      <View style={styles.foot}>
        <Pressable
          onPress={() => router.push(`/u/${card.poster_handle}`)}
          hitSlop={4}
          accessibilityRole="link"
          accessibilityLabel={`${name}'s profile`}
          style={styles.who}>
          <Avatar uri={card.poster_avatar_url} name={card.poster_display_name} handle={card.poster_handle} size={18} />
          <ThemedText type="small" numberOfLines={1} style={styles.whoText}>
            {name}
          </ThemedText>
          <Tick handle={card.poster_handle} size={12} disc />
        </Pressable>
        <View style={styles.acts}>
          <Pressable
            onPress={() => {
              if (!liked) haptics.light();
              onLike(!liked);
            }}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityState={{ selected: liked }}
            accessibilityLabel={`${liked ? 'Unlike' : 'Like'}${likes ? `, ${likes === 1 ? '1 like' : `${formatCount(likes)} likes`}` : ''}`}
            style={styles.chip}>
            <Ionicons name={liked ? 'heart' : 'heart-outline'} size={13} color={liked ? BRAND.accent : '#fff'} />
            {likes ? <ThemedText type="small" style={styles.chipText}>{formatCount(likes)}</ThemedText> : null}
          </Pressable>
          <Pressable
            onPress={onOpenComments}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={card.comment_count ? `Comments, ${card.comment_count}` : 'Add a comment'}
            style={styles.chip}>
            <Ionicons name="chatbubble-outline" size={12} color="#fff" />
            {card.comment_count ? (
              <ThemedText type="small" style={styles.chipText}>{formatCount(card.comment_count)}</ThemedText>
            ) : null}
          </Pressable>
        </View>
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
  clear: { backgroundColor: 'transparent' },
  foot: {
    position: 'absolute',
    left: 6,
    right: 6,
    bottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  burst: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  acts: { flexDirection: 'row', gap: 4, flexShrink: 0 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  chipText: { color: '#fff', fontSize: 12, lineHeight: 16 },
  who: {
    flexShrink: 1,
    minWidth: 0,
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
