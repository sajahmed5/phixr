import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useFocusEffect, useIsFocused, useNavigation } from 'expo-router';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';

import { VideoOverlays } from '@/components/video-overlays';
import { parseVideoOverlays } from '@/lib/video-overlays';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewToken,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';

import { CollectionPicker } from '@/components/collection-picker';
import { CommentSheet } from '@/components/comments/comment-sheet';
import { FollowingBoard } from '@/components/deck/following-board';
import { FollowingEmpty } from '@/components/deck/following-empty';
import { PeopleToFollow } from '@/components/deck/people-to-follow';
import { SuggestedStrip } from '@/components/deck/suggested-strip';
import { MessagesButton } from '@/components/messages-button';
import { HeartBurst } from '@/components/heart-burst';
import { StoriesRail } from '@/components/deck/stories-rail';
import { MentionText } from '@/components/mention-text';
import { ShareSheet } from '@/components/share-sheet';
import { SensitiveCover } from '@/components/sensitive-cover';
import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { NameWithTick } from '@/components/ui/tick';
import { BRAND, TAB_BAR_CLEARANCE } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { useMyTeenRules } from '@/lib/teen-rules';
import { getBookmarkState } from '@/lib/bookmarks';
import { fetchFollowingFeed, toggleFeedLike, totalLikes, type DeckCard } from '@/lib/deck';
import { formatCount } from '@/lib/format';
import {
  addFollowingSeconds,
  cachedFollowingLayout,
  countFollowing,
  fetchFollowingLayout,
  flushFollowingCounts,
  subscribeFollowingLayout,
  type LayoutState,
} from '@/lib/following-layout';
import { LeaveSheetContext, useOpen, type LeaveSheet } from '@/lib/leave-sheet';
import { mediaSource, resolveDeckMedia } from '@/lib/media';
import { clock, LONG_VIDEO_SECONDS } from '@/lib/video-trim';
import { isOpenablePlace, placeHref } from '@/lib/places';
import { formatRelative } from '@/lib/relative-time';
import { getMuted, setMutedPreference, subscribeMute } from '@/lib/mute-preference';
import { cachedVideoUri } from '@/lib/video-cache';
import { getMyWellbeing } from '@/lib/wellbeing';

const PAGE = 15;
/** The "Suggested for you" strip sits after this post (0-based). */
const STRIP_AFTER = 2;
/** Long enough for the Board tile to have let go of its player (see FeedVideo). */
const TAKE_OVER_MS = 120;

/**
 * Persistent Instagram/TikTok-style feed for the Following tab: a scrollable list of
 * recent posts from accounts you follow, paginated, NOT consumed by swiping. The heart
 * (button or double tap) is a FEED like — its own counter, not a deck swipe, no points
 * (brief 2A); comment/share reuse the shared sheets.
 *
 * #103: two layouts — this List, or the Board (two-column mosaic; a tap pops the
 * post up). Which one comes from lib/following-layout (your pick in Settings, else
 * the split), and anonymous counts per layout let the two be compared.
 */
export function FollowingFeed() {
  const theme = useTheme();
  // Where a teen's country switches suggestions off (UK: Ofcom ICU F1.2), they're shown none
  // and find people by search. Hidden until the switches are known.
  const { user, profile } = useAuth();
  const teenRules = useMyTeenRules(user?.id, profile?.age_band === 'minor');
  const noSuggestions = teenRules === null || teenRules.no_suggestions === true;
  const [layout, setLayout] = useState<LayoutState | null>(cachedFollowingLayout);
  useEffect(() => subscribeFollowingLayout(setLayout), []);
  // Board: the post popped up over the mosaic.
  const [openCard, setOpenCard] = useState<DeckCard | null>(null);
  // Its tile's player, if that was playing: the pop-up carries on from there.
  const [openPlayer, setOpenPlayer] = useState<VideoPlayer | null>(null);
  // Wellbeing: "Hide like counts on other posts". No numbers until that's known.
  const [hideCounts, setHideCounts] = useState(true);
  const [cards, setCards] = useState<DeckCard[] | null>(null); // null = first load
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [atEnd, setAtEnd] = useState(false);
  const [failed, setFailed] = useState(false);
  // "People you might like": 'start' when the feed is empty, 'more' when asked for (the
  // header button, or See all). It stays while you follow people and visit their profiles,
  // and gives way to the feed on Done, or when you leave the tab and come back.
  const [discover, setDiscover] = useState<null | 'start' | 'more'>(null);
  // Done was tapped: an empty feed shows its message, not the list again, until the tab is left.
  const dismissed = useRef(false);
  const navigation = useNavigation();
  // The header button and a second tap on the Following tab both close the list again
  // (report 125: it could only be left with Done). Read through a ref by the header.
  const discoverRef = useRef(discover);
  useEffect(() => {
    discoverRef.current = discover;
  }, [discover]);
  const toggleRef = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={styles.headerButtons}>
          {noSuggestions ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Find people to follow"
              hitSlop={8}
              onPress={() => toggleRef.current()}
              style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}>
              <Ionicons name="person-add-outline" size={22} color={theme.text} />
            </Pressable>
          )}
          <MessagesButton />
        </View>
      ),
    });
  }, [navigation, theme.text, noSuggestions]);
  // Goes up when the list starts again from the top, so a page asked for before that is dropped.
  const start = useRef(0);
  const shown = useRef<DeckCard[] | null>(null);
  useEffect(() => {
    shown.current = cards;
  }, [cards]);
  const [commentsFor, setCommentsFor] = useState<DeckCard | null>(null);
  const [shareFor, setShareFor] = useState<DeckCard | null>(null);
  // Only posts actually on screen play their video — not every video the list has
  // rendered ahead (which used to stream several clips at once).
  const [visibleIds, setVisibleIds] = useState<Set<string>>(() => new Set());
  const [viewabilityConfig] = useState(() => ({ itemVisiblePercentThreshold: 60 }));
  // FlatList needs this callback to keep the same identity for the list's lifetime.
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<DeckCard>[] }) => {
      setVisibleIds(new Set(viewableItems.map((v) => v.item?.id).filter(Boolean) as string[]));
    },
    [],
  );

  const load = useCallback(async (fromTop: boolean) => {
    try {
      const first = await resolveDeckMedia(await fetchFollowingFeed(null, PAGE));
      setFailed(false);
      // Nothing to show: start with people to follow (unless Done was just tapped).
      if (first.length === 0 && !dismissed.current) setDiscover((d) => d ?? 'start');
      const known = new Set(shown.current?.map((c) => c.id));
      // Coming back: keep the place. Starting again only if asked, or if there's more new
      // than fits (it would leave a gap).
      if (fromTop || !first.some((c) => known.has(c.id))) {
        start.current += 1;
        setCards(first);
        setAtEnd(first.length < PAGE);
        return;
      }
      const oldest = first[first.length - 1].created_at;
      // Anything that recent and no longer sent has gone (deleted, or unfollowed).
      setCards((prev) => [...first, ...(prev ?? []).filter((c) => c.created_at < oldest)]);
    } catch {
      // Keep whatever is already there.
      setFailed(true);
      setCards((prev) => prev ?? []);
    }
  }, []);

  // Refresh the top whenever the tab regains focus — so following someone from elsewhere
  // (e.g. a profile) makes their posts appear here without a manual pull-to-refresh.
  useFocusEffect(
    useCallback(() => {
      void load(false);
      void getMyWellbeing()
        .then((w) => setHideCounts(w.hide_like_counts_others))
        .catch(() => setHideCounts(false));
      // Layout can change in Settings while away; counts start once it's known.
      let since = Date.now();
      let shownAs: LayoutState | null = cachedFollowingLayout();
      void fetchFollowingLayout()
        .then((s) => {
          shownAs = s;
          countFollowing('tab_opens', s);
        })
        .catch(() => {
          shownAs = shownAs ?? { layout: 'list', source: 'assigned' };
          setLayout(shownAs);
        });
      // Time on the tab, paused while the app is in the background.
      const sub = AppState.addEventListener('change', (st) => {
        if (st === 'active') since = Date.now();
        else if (st === 'background') {
          addFollowingSeconds((Date.now() - since) / 1000, shownAs);
          since = Date.now();
        }
      });
      return () => {
        sub.remove();
        addFollowingSeconds((Date.now() - since) / 1000, shownAs);
        void flushFollowingCounts();
        // Left for another tab (not just to someone's profile on top): next time, the feed.
        const tabs = navigation.getState();
        const here = tabs?.routes[tabs.index ?? 0]?.name;
        if (here && here !== 'following') {
          dismissed.current = false;
          setDiscover(null);
        }
      };
    }, [load, navigation]),
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }, [load]);

  const doneDiscovering = useCallback(() => {
    dismissed.current = true;
    setDiscover(null);
    void refresh();
  }, [refresh]);
  const findPeople = useCallback(() => setDiscover('more'), []);
  useEffect(() => {
    toggleRef.current = () => (discoverRef.current ? doneDiscovering() : setDiscover('more'));
  }, [doneDiscovering]);
  useEffect(() => {
    const unsubscribe = (
      navigation as unknown as { addListener: (e: 'tabPress', cb: () => void) => () => void }
    ).addListener('tabPress', () => {
      if (navigation.isFocused() && discoverRef.current) doneDiscovering();
    });
    return unsubscribe;
  }, [navigation, doneDiscovering]);

  const loadMore = useCallback(async () => {
    if (loadingMore || atEnd || !cards || cards.length === 0) return;
    setLoadingMore(true);
    const from = start.current;
    try {
      const before = cards[cards.length - 1].created_at;
      const next = await resolveDeckMedia(await fetchFollowingFeed(before, PAGE));
      if (from !== start.current) return;
      setCards((prev) => {
        const known = new Set(prev?.map((c) => c.id));
        return [...(prev ?? []), ...next.filter((c) => !known.has(c.id))];
      });
      if (next.length < PAGE) setAtEnd(true);
    } catch {
      /* keep what we have */
    } finally {
      setLoadingMore(false);
    }
  }, [cards, loadingMore, atEnd]);

  const bumpComments = useCallback((id: string, d: number) => {
    if (d > 0) countFollowing('comments');
    setCards((prev) =>
      prev?.map((c) => (c.id === id ? { ...c, comment_count: Math.max(0, c.comment_count + d) } : c)) ?? prev,
    );
    setOpenCard((c) => (c?.id === id ? { ...c, comment_count: Math.max(0, c.comment_count + d) } : c));
  }, []);

  // Keep the list in step with a like made in the pop-up (and count it).
  const onLiked = useCallback((id: string, liked: boolean) => {
    if (liked) countFollowing('likes');
    const patch = (c: DeckCard) =>
      c.id === id
        ? {
            ...c,
            my_feed_like: liked,
            feed_like_count: Math.max(0, (c.feed_like_count ?? 0) + (liked ? 1 : -1)),
          }
        : c;
    setCards((prev) => prev?.map(patch) ?? prev);
  }, []);

  const openShare = useCallback((card: DeckCard) => {
    countFollowing('shares');
    setShareFor(card);
  }, []);

  if (discover && !noSuggestions) {
    return <PeopleToFollow key={discover} mode={discover} onDone={doneDiscovering} />;
  }

  if (cards === null || layout === null) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={theme.textSecondary} />
      </View>
    );
  }

  if (cards.length === 0 && failed) {
    return (
      <View style={styles.center}>
        <ThemedText type="default" themeColor="textSecondary">
          Couldn&apos;t load Following.
        </ThemedText>
        <Button title="Try again" variant="secondary" onPress={() => void refresh()} loading={refreshing} />
      </View>
    );
  }

  const footer = loadingMore ? (
    <ActivityIndicator style={{ padding: 16 }} color={theme.textSecondary} />
  ) : atEnd && cards.length > 0 ? (
    <View style={styles.caughtUp} accessibilityRole="text">
      <Ionicons name="checkmark-circle-outline" size={28} color={theme.textSecondary} />
      <ThemedText type="smallBold" themeColor="textSecondary">
        You&apos;re all caught up
      </ThemedText>
    </View>
  ) : null;

  const sheets = (
    <>
      {commentsFor ? (
        <CommentSheet
          postId={commentsFor.id}
          postOwnerId={commentsFor.user_id}
          onClose={() => setCommentsFor(null)}
          onCountDelta={(d) => bumpComments(commentsFor.id, d)}
        />
      ) : null}
      {shareFor ? (
        <ShareSheet
          post={{ id: shareFor.id, caption: shareFor.caption }}
          onClose={() => setShareFor(null)}
        />
      ) : null}
    </>
  );

  if (layout.layout === 'board') {
    return (
      <>
        {/* Before the Board, so it lets go of a tile's player before that player is released. */}
        <PostPopup
          card={openCard}
          player={openPlayer}
          hideCounts={hideCounts}
          onClose={() => setOpenCard(null)}
          onLeave={() => {
            setOpenCard(null);
            setCommentsFor(null);
            setShareFor(null);
          }}
          onOpenComments={setCommentsFor}
          onOpenShare={openShare}
          onLiked={onLiked}>
          {/* The sheets live inside the pop-up's window while it's open, so they draw on top. */}
          {openCard ? sheets : null}
        </PostPopup>
        <FollowingBoard
          cards={cards}
          header={
            <>
              <StoriesRail />
              {noSuggestions ? null : <SuggestedStrip onSeeAll={findPeople} />}
            </>
          }
          footer={footer}
          empty={<FollowingEmpty onReload={refresh} onFindPeople={noSuggestions ? undefined : findPeople} />}
          refreshing={refreshing}
          onRefresh={refresh}
          onEndReached={loadMore}
          openId={openCard?.id ?? null}
          hideCounts={hideCounts}
          onOpen={(c, player) => {
            countFollowing('post_opens');
            setOpenPlayer(player);
            setOpenCard(c);
          }}
          onOpenComments={setCommentsFor}
          onLiked={onLiked}
        />
        {openCard ? null : sheets}
      </>
    );
  }

  return (
    <>
      <FlatList
        data={cards}
        keyExtractor={(c) => c.id}
        ListHeaderComponent={<StoriesRail />}
        ListEmptyComponent={<FollowingEmpty onReload={refresh} onFindPeople={noSuggestions ? undefined : findPeople} />}
        contentContainerStyle={{ paddingBottom: TAB_BAR_CLEARANCE }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.textSecondary} />
        }
        onEndReached={loadMore}
        onEndReachedThreshold={0.6}
        viewabilityConfig={viewabilityConfig}
        onViewableItemsChanged={onViewableItemsChanged}
        // Keep the render window tight: every rendered video card owns a player, and the
        // FlatList defaults (windowSize 21, 10 initial) mounted a dozen of them at once.
        initialNumToRender={4}
        windowSize={5}
        renderItem={({ item, index }) => (
          <>
            <FeedCard
              card={item}
              active={visibleIds.has(item.id)}
              hideCounts={hideCounts}
              onOpenComments={() => setCommentsFor(item)}
              onOpenShare={() => openShare(item)}
              onLiked={(liked) => onLiked(item.id, liked)}
            />
            {/* "Suggested for you" after the third post (or the last, if fewer). */}
            {!noSuggestions && index === Math.min(STRIP_AFTER, cards.length - 1) ? (
              <SuggestedStrip onSeeAll={findPeople} />
            ) : null}
          </>
        )}
        ListFooterComponent={footer}
      />
      {sheets}
    </>
  );
}

/**
 * Board: the tapped post, popped up over the mosaic — the same card as the List
 * (like, comment, share, save, caption, place, tags; double-tap likes). Swipe down
 * (iOS) or tap X / back to return to the board where you were.
 */
function PostPopup({
  card,
  player,
  hideCounts,
  onClose,
  onLeave,
  onOpenComments,
  onOpenShare,
  onLiked,
  children,
}: {
  card: DeckCard | null;
  player: VideoPlayer | null;
  hideCounts: boolean;
  onClose: () => void;
  /** Going somewhere else from inside: close it and anything open on top. */
  onLeave: () => void;
  onOpenComments: (c: DeckCard) => void;
  onOpenShare: (c: DeckCard) => void;
  onLiked: (id: string, liked: boolean) => void;
  children?: React.ReactNode;
}) {
  const theme = useTheme();
  const leave = useCallback<LeaveSheet>(
    (go) => {
      onLeave();
      go();
    },
    [onLeave],
  );
  return (
    <Modal
      visible={!!card}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}>
      <LeaveSheetContext.Provider value={leave}>
      <GestureHandlerRootView style={[styles.popup, { backgroundColor: theme.background }]}>
        <View style={styles.popupBar}>
          <View style={[styles.popupGrip, { backgroundColor: theme.textSecondary }]} />
          <Pressable
            onPress={onClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Close post"
            style={styles.popupClose}>
            <Ionicons name="close" size={24} color={theme.text} />
          </Pressable>
        </View>
        {card ? (
          <ScrollView contentContainerStyle={{ paddingBottom: 32 }}>
            <FeedCard
              key={card.id}
              card={card}
              active
              player={player}
              hideCounts={hideCounts}
              onOpenComments={() => onOpenComments(card)}
              onOpenShare={() => onOpenShare(card)}
              onLiked={(liked) => onLiked(card.id, liked)}
            />
          </ScrollView>
        ) : null}
      </GestureHandlerRootView>
      {children}
      </LeaveSheetContext.Provider>
    </Modal>
  );
}

const FeedCard = memo(function FeedCard({
  card,
  active,
  player,
  hideCounts,
  onOpenComments,
  onOpenShare,
  onLiked,
}: {
  card: DeckCard;
  /** On screen right now — only then does its video play. */
  active: boolean;
  /** A Board tile's player, already on this video. */
  player?: VideoPlayer | null;
  hideCounts: boolean;
  onOpenComments: () => void;
  onOpenShare: () => void;
  /** Told after a heart toggle succeeds (keeps the Board in step; counts likes). */
  onLiked?: (liked: boolean) => void;
}) {
  // Carousel pages beyond the cover. resolveDeckMedia already fetched and signed these
  // (card.carousel, cover first) — the feed used to run the same post_media query and
  // signing a second time via getExtrasForPosts and throw the first result away.
  const extras = useMemo(() => card.carousel?.slice(1) ?? [], [card.carousel]);
  const theme = useTheme();
  const open = useOpen();
  // Nothing plays behind another screen, or behind the sensitive cover.
  const focused = useIsFocused();
  const { width: winW } = useWindowDimensions();
  const [page, setPage] = useState(0);
  // Sensitive cover (6B): server never sends these to minors.
  const [revealed, setRevealed] = useState(false);
  const plays = active && focused && (!card.sensitive || revealed);
  // The heart reflects FEED likes only; the shown count is deck + feed likes
  // combined (a like is a like to viewers — creators see the split in analytics).
  const [liked, setLiked] = useState(Boolean(card.my_feed_like));
  const [likeCount, setLikeCount] = useState(totalLikes(card));
  const [saveOpen, setSaveOpen] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    void getBookmarkState(card.id)
      .then((s) => alive && setSaved(s.saved))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [card.id]);

  // Heart toggle: a FEED like (post_likes), never a deck swipe. Optimistic; reverts on failure.
  const toggle = () => {
    const next = !liked;
    setLiked(next);
    setLikeCount((n) => n === null ? null : Math.max(0, n + (next ? 1 : -1)));
    toggleFeedLike(card.id)
      .then(() => onLiked?.(next))
      .catch(() => {
        setLiked(!next);
        setLikeCount((n) => n === null ? null : Math.max(0, n + (next ? -1 : 1)));
      });
  };

  // Double-tapping the media likes (never unlikes), like Instagram. The heart
  // pops either way — the tap deserves visible feedback even when already liked (#68).
  const [burst, setBurst] = useState(0);
  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDuration(260)
    .runOnJS(true)
    .onEnd(() => {
      if (!liked) toggle();
      setBurst((n) => n + 1);
    });

  return (
    <View style={[styles.card, { borderBottomColor: theme.border }]}>
      <Pressable
        style={styles.header}
        onPress={() => open({ pathname: '/u/[handle]', params: { handle: card.poster_handle } })}
        accessibilityRole="button"
        accessibilityLabel={`Open @${card.poster_handle}`}>
        <Avatar uri={card.poster_avatar_url} name={card.poster_display_name} handle={card.poster_handle} size={38} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <NameWithTick handle={card.poster_handle}>
            <ThemedText type="smallBold" numberOfLines={1}>
              {card.poster_display_name}
            </ThemedText>
          </NameWithTick>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            @{card.poster_handle} · {formatRelative(card.created_at)}
          </ThemedText>
        </View>
      </Pressable>

      <GestureDetector gesture={doubleTap}>
      <View>
      {card.sensitive && !revealed ? <SensitiveCover onReveal={() => setRevealed(true)} /> : null}
      {extras.length === 0 ? (
        card.media_type === 'video' ? (
          <FeedVideo
            uri={card.media_url}
            poster={card.thumbnail_url}
            overlays={card.overlays}
            active={plays}
            shared={player}
            seconds={card.duration_seconds}
            onWatch={(from) =>
              open({ pathname: '/watch/[id]', params: { id: card.id, from: String(Math.floor(from)) } })
            }
          />
        ) : (
          <Image
            source={mediaSource(card.media_url)}
            style={styles.media}
            contentFit="cover"
            accessibilityLabel={card.alt_text ?? undefined}
          />
        )
      ) : (
        // Carousel: horizontal pager (cover + extras) with a counter pill + dots.
        <View>
          <ScrollView
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onScroll={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / winW))}
            scrollEventThrottle={16}
            style={{ width: winW }}>
            {[{ media_url: card.media_url, media_type: card.media_type }, ...extras].map((m, i) => (
              <View key={i} style={{ width: winW }}>
                {m.media_type === 'video' ? (
                  <FeedVideo
                    uri={m.media_url}
                    poster={i === 0 ? card.thumbnail_url : undefined}
                    active={plays && page === i}
                    shared={i === 0 ? player : null}
                  />
                ) : (
                  <Image source={mediaSource(m.media_url)} style={styles.media} contentFit="cover" />
                )}
              </View>
            ))}
          </ScrollView>
          <View style={styles.pagePill}>
            <ThemedText type="small" style={{ color: '#fff' }}>{page + 1}/{extras.length + 1}</ThemedText>
          </View>
          <View style={styles.dots}>
            {Array.from({ length: extras.length + 1 }).map((_, i) => (
              <View key={i} style={[styles.dot, { backgroundColor: i === page ? BRAND.accent : theme.backgroundSelected }]} />
            ))}
          </View>
        </View>
      )}
      <HeartBurst trigger={burst} />
      </View>
      </GestureDetector>

      <View style={styles.actions}>
        <Pressable onPress={toggle} hitSlop={8} style={styles.actionBtn} accessibilityRole="button" accessibilityLabel={liked ? 'Unlike' : 'Like'}>
          <Ionicons name={liked ? 'heart' : 'heart-outline'} size={24} color={liked ? BRAND.accent : theme.text} />
          {likeCount === null || hideCounts ? null : (
            <ThemedText type="smallBold">{formatCount(likeCount)}</ThemedText>
          )}
        </Pressable>
        <Pressable onPress={onOpenComments} hitSlop={8} style={styles.actionBtn} accessibilityRole="button" accessibilityLabel="Comments">
          <Ionicons name="chatbubble-outline" size={22} color={theme.text} />
          <ThemedText type="smallBold">{formatCount(card.comment_count)}</ThemedText>
        </Pressable>
        <Pressable onPress={onOpenShare} hitSlop={8} style={styles.actionBtn} accessibilityRole="button" accessibilityLabel="Share">
          <Ionicons name="paper-plane-outline" size={22} color={theme.text} />
        </Pressable>
        <View style={{ flex: 1 }} />
        <Pressable onPress={() => setSaveOpen(true)} hitSlop={8} style={styles.actionBtn} accessibilityRole="button" accessibilityLabel={saved ? 'Saved — edit collection' : 'Save'}>
          <Ionicons name={saved ? 'bookmark' : 'bookmark-outline'} size={22} color={saved ? BRAND.accent : theme.text} />
        </Pressable>
      </View>

      {saveOpen ? (
        <CollectionPicker postId={card.id} visible={saveOpen} onClose={() => setSaveOpen(false)} onChange={setSaved} />
      ) : null}

      {card.caption ? (
        <MentionText type="default" style={styles.caption} numberOfLines={5}>
          {card.caption}
        </MentionText>
      ) : null}

      {card.place ? (
        <Pressable
          onPress={isOpenablePlace(card.place) ? () => open(placeHref(card.place!)) : undefined}
          disabled={!isOpenablePlace(card.place)}
          accessibilityRole="link"
          accessibilityLabel={`Open ${card.place.label}`}
          style={({ pressed }) => [styles.locationRow, pressed && { opacity: 0.6 }]}>
          <Ionicons name={card.place.isBusiness ? 'storefront' : 'location'} size={13} color={BRAND.accent} />
          <ThemedText type="small" style={{ color: theme.text, fontWeight: '600' }} numberOfLines={1}>
            {card.place.label}
          </ThemedText>
        </Pressable>
      ) : null}

      {card.tags.length > 0 ? (
        <View style={styles.tagRow}>
          {card.tags.map((t) => (
            <Pressable
              key={t}
              onPress={() => open({ pathname: '/tag/[name]', params: { name: t } })}
              accessibilityRole="button"
              accessibilityLabel={`See the ${t} tag`}>
              <ThemedText type="small" style={{ color: theme.tint }}>
                #{t}
              </ThemedText>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
});

function FeedVideo({
  uri,
  poster,
  overlays,
  active,
  shared,
  seconds,
  onWatch,
}: {
  uri: string;
  poster?: string;
  overlays?: unknown;
  active: boolean;
  /** A Board tile's player, already playing this video: used instead of our own. */
  shared?: VideoPlayer | null;
  /** Set on long videos: the first minute plays here. */
  seconds?: number | null;
  /** `from`: the second it had reached. */
  onWatch?: (from: number) => void;
}) {
  const overlaysParsed = useMemo(() => parseVideoOverlays(overlays), [overlays]);
  const [box, setBox] = useState({ w: 0, h: 0 });
  // Same global, persisted mute preference as the Home deck: muted until the user
  // unmutes once, then that choice carries across cards, tabs and sessions.
  const [muted, setMuted] = useState(getMuted());
  // The player starts EMPTY: a paused expo-video player with a source still buffers from
  // the network, and the list keeps several cards mounted — that streamed clips nobody
  // watched. The source loads the first time the card is actually on screen; until then
  // the poster fills the frame. A copy downloaded ahead on Wi-Fi plays from disk.
  const loaded = useRef(!!shared);
  const wanted = useRef(false); // still on screen by the time it has loaded?
  const own = useVideoPlayer(null, (p) => {
    p.loop = true;
    p.muted = getMuted();
  });
  const player = shared ?? own;
  // The tile's view has to be gone first: Android shows a player in one place only.
  const [attached, setAttached] = useState(!shared || Platform.OS !== 'android');
  useEffect(() => {
    if (attached) return;
    const t = setTimeout(() => setAttached(true), TAKE_OVER_MS);
    return () => clearTimeout(t);
  }, [attached]);
  useEffect(() => subscribeMute((m) => {
    player.muted = m;
    setMuted(m);
  }), [player]);
  useEffect(() => {
    if (!seconds) return;
    // eslint-disable-next-line react-hooks/immutability -- expo-video's player is a mutable controller by design
    player.timeUpdateEventInterval = 1;
    const sub = player.addListener('timeUpdate', ({ currentTime }) => {
      if (currentTime >= LONG_VIDEO_SECONDS) player.currentTime = 0;
    });
    return () => sub.remove();
  }, [player, seconds]);
  // eslint-disable-next-line react-hooks/immutability -- expo-video's player is a mutable controller by design
  useEffect(() => {
    wanted.current = active;
    if (active && !loaded.current) {
      loaded.current = true;
      player
        .replaceAsync(cachedVideoUri(uri))
        // Mute is already current: set at creation and kept in sync by subscribeMute.
        .then(() => {
          if (wanted.current) player.play();
        })
        .catch(() => {
          loaded.current = false; // let the next activation retry
        });
    } else if (active) {
      // eslint-disable-next-line react-hooks/immutability -- expo-video's player is a mutable controller by design
      player.muted = getMuted();
      player.play();
    } else {
      player.pause();
    }
  }, [active, player, uri]);
  function toggleMute() {
    const next = !muted;
    // eslint-disable-next-line react-hooks/immutability -- expo-video's player is a mutable controller by design
    player.muted = next;
    setMuted(next);
    setMutedPreference(next);
  }
  return (
    <View onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {poster ? (
        <Image source={mediaSource(poster)} style={[styles.media, StyleSheet.absoluteFill]} contentFit="cover" />
      ) : null}
      {/* pointerEvents="none": the native VideoView otherwise swallows taps above the JS
          layer (same fix as the Home deck), which would block the mute button. */}
      {attached ? (
        <VideoView player={player} style={[styles.media, styles.clear]} contentFit="cover" nativeControls={false} pointerEvents="none" />
      ) : (
        <View style={[styles.media, styles.clear]} />
      )}
      <VideoOverlays overlays={overlaysParsed} width={box.w} height={box.h} />
      {seconds ? (
        <>
          <View style={styles.lengthPill} pointerEvents="none">
            <ThemedText type="small" style={{ color: '#fff' }}>
              {clock(seconds)}
            </ThemedText>
          </View>
          <Pressable
            onPress={() => onWatch?.(player.currentTime)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Watch the full video, ${clock(seconds)}`}
            style={({ pressed }) => [styles.watchFull, pressed && { opacity: 0.7 }]}>
            <Ionicons name="play" size={14} color="#fff" />
            <ThemedText type="smallBold" style={{ color: '#fff' }}>
              Watch full video
            </ThemedText>
          </Pressable>
        </>
      ) : null}
      <Pressable
        onPress={toggleMute}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={muted ? 'Unmute video' : 'Mute video'}
        style={({ pressed }) => [styles.muteBadge, pressed && { opacity: 0.7 }]}>
        <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={16} color="#fff" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  headerButtons: { flexDirection: 'row', alignItems: 'center', gap: 18, paddingLeft: 16, paddingRight: 12 },
  card: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 12, marginBottom: 4 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10 },
  media: { width: '100%', aspectRatio: 4 / 5, backgroundColor: '#111' },
  // So the poster behind shows until the first frame.
  clear: { backgroundColor: 'transparent' },
  muteBadge: { position: 'absolute', bottom: 12, right: 12, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 999, padding: 8 },
  lengthPill: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  watchFull: { position: 'absolute', bottom: 12, left: 12, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  pagePill: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 8 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 20, paddingHorizontal: 14, paddingTop: 10 },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  caption: { paddingHorizontal: 14, paddingTop: 8 },
  caughtUp: { alignItems: 'center', gap: 6, paddingVertical: 28 },
  popup: { flex: 1 },
  popupBar: { height: 44, alignItems: 'center', justifyContent: 'center' },
  popupGrip: { width: 38, height: 5, borderRadius: 3, opacity: 0.4 },
  popupClose: { position: 'absolute', right: 14, top: 10 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 14, paddingTop: 6 },
  locationRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 14, paddingTop: 6 },
});
