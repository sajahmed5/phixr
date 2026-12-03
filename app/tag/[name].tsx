import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useTheme } from '@/hooks/use-theme';
import { LikeCountBadge } from '@/components/ui/like-count-badge';
import { LikedBadge } from '@/components/ui/liked-badge';
import { mediaSource } from '@/lib/media';
import { useMyLikes } from '@/lib/my-likes';
import { useHideOthersLikeCounts } from '@/lib/wellbeing';
import { PAGE, getTagMeta, searchPostsByTag, type SearchPost, type TagMeta } from '@/lib/search';

/**
 * Tag page: name, post count, and a grid of recent posts. Tap a post to swipe through
 * everything with this tag. Tags aren't followed — this is a browse/discover surface.
 */
export default function TagPage() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const cell = Math.floor((width - 4) / 3);

  const [meta, setMeta] = useState<TagMeta | null>(null);
  const [posts, setPosts] = useState<SearchPost[]>([]);
  // The tag's number counts public posts; this list can hold more (your own, a friend's).
  const count = Math.max(meta?.post_count ?? 0, posts.length);
  // #33: posts I've already liked get a small orange heart. Tag pages deliberately show
  // EVERYTHING (they're a browse surface); the heart tells you which ones you've liked. It's
  // checked again on return, so liking one here shows straight away (report 115).
  const liked = useMyLikes(posts.map((p) => p.id));
  const hideCounts = useHideOthersLikeCounts();
  const tileState = useMemo(() => ({ liked, hideCounts }), [liked, hideCounts]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const offset = useRef(0);

  useEffect(() => {
    let live = true;
    (async () => {
      setLoading(true);
      try {
        const [m, p] = await Promise.all([getTagMeta(name), searchPostsByTag(name, 0)]);
        if (!live) return;
        setMeta(m);
        setPosts(p);
        setHasMore(p.length === PAGE);
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [name]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    offset.current += PAGE;
    try {
      const p = await searchPostsByTag(name, offset.current);
      setPosts((prev) => [...prev, ...p]);
      setHasMore(p.length === PAGE);
    } catch {
      /* keep */
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, hasMore, name]);

  return (
    <ThemedView style={{ flex: 1 }}>
      <Stack.Screen options={{ headerShown: true, title: `#${name}` }} />

      <FlatList
        data={posts}
        // Redraw tiles when hearts or the hide-counts setting arrive after the posts.
        extraData={tileState}
        numColumns={3}
        keyExtractor={(p) => p.id}
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
        ListHeaderComponent={
          <View style={styles.meta}>
            <View style={{ flex: 1 }}>
              <ThemedText type="subtitle">#{name}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {count.toLocaleString()} {count === 1 ? 'post' : 'posts'} · tap a post to swipe
              </ThemedText>
            </View>
          </View>
        }
        renderItem={({ item, index }) => (
          <Pressable
            onPress={() => router.push({ pathname: '/deck', params: { tag: name, start: String(index) } })}
            style={{ width: cell, height: cell, padding: 1 }}>
            <Image source={mediaSource(item.thumbnail_url)} style={styles.gridImg} contentFit="cover" recyclingKey={item.id} />
            {item.media_type === 'video' ? (
              <View style={styles.playBadge}>
                <Ionicons name="play" size={12} color="#fff" />
              </View>
            ) : null}
            {liked.has(item.id) ? <LikedBadge /> : null}
            <LikeCountBadge count={item.like_count} hidden={hideCounts} />
          </Pressable>
        )}
        onEndReachedThreshold={0.5}
        onEndReached={loadMore}
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator style={{ padding: 24 }} color={theme.textSecondary} />
          ) : (
            <ThemedText type="default" themeColor="textSecondary" style={{ textAlign: 'center', padding: 24 }}>
              No posts with this tag yet.
            </ThemedText>
          )
        }
        ListFooterComponent={loadingMore ? <ActivityIndicator style={{ padding: 16 }} color={theme.textSecondary} /> : null}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  meta: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  followBtn: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8, borderWidth: 1, minWidth: 96, alignItems: 'center' },
  gridImg: { flex: 1, borderRadius: 2, backgroundColor: '#222' },
  playBadge: { position: 'absolute', top: 6, right: 6, backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 999, padding: 3 },
});
