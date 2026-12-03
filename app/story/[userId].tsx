import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useKeyboardHeight } from '@/lib/use-keyboard-height';
import { ThemedText } from '@/components/themed-text';
import { ActionMenu } from '@/components/ui/action-menu';
import { useTheme } from '@/hooks/use-theme';
import { confirm } from '@/lib/confirm';
import { mediaSource, prefetchImage } from '@/lib/media';
import { blockUser, reportUser } from '@/lib/profile';
import { formatRelative } from '@/lib/relative-time';
import {
  deleteStory,
  getStoryViewers,
  getUserStories,
  markStoryViewed,
  replyToStory,
  type Story,
  type StoryViewer,
} from '@/lib/stories';
import { messagingErrorText } from '@/lib/messages';
import { supabase } from '@/lib/supabase';
import { AppTextInput } from '@/components/ui/app-text';
import { NameWithTick } from '@/components/ui/tick';
import { useConfirmEmail } from '@/lib/confirm-email';

const { width: W, height: H } = Dimensions.get('window');
const IMAGE_MS = 5000;
const MAX_VIDEO_MS = 30000;

/** One progress bar. Always the animated style: swapping it for a plain one left a skipped
 *  story's bar at wherever it had got to. */
function BarFill({ state, progress }: { state: 'done' | 'now' | 'next'; progress: SharedValue<number> }) {
  const style = useAnimatedStyle(() => ({
    width: `${(state === 'done' ? 1 : state === 'now' ? progress.value : 0) * 100}%`,
  }));
  return <Animated.View style={[styles.barFill, style]} />;
}

export default function StoryViewerScreen() {
  const { ask } = useConfirmEmail();
  const { userId, ids } = useLocalSearchParams<{ userId: string; ids?: string }>();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();

  const accounts = useMemo(() => (ids ? ids.split(',').filter(Boolean) : [userId]), [ids, userId]);
  const [accountIndex, setAccountIndex] = useState(Math.max(0, accounts.indexOf(userId)));
  const [stories, setStories] = useState<Story[]>([]);
  const [seg, setSeg] = useState(0);
  const [loading, setLoading] = useState(true);
  const [paused, setPaused] = useState(false);
  const [ownerName, setOwnerName] = useState('');
  const [ownerHandle, setOwnerHandle] = useState<string | null>(null);
  const [ownerAvatar, setOwnerAvatar] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  // Who a reply, report or block is for: fixed when it's opened, whatever plays after.
  const [replyTo, setReplyTo] = useState<{ id: string; name: string } | null>(null);
  const [menuFor, setMenuFor] = useState<{ id: string; name: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [viewers, setViewers] = useState<StoryViewer[] | null>(null);

  const progress = useSharedValue(0);
  const currentUserId = accounts[accountIndex];
  const story = stories[seg];
  // Held, typing a reply, or with a menu or list open: nothing moves on underneath.
  const still = paused || !!replyTo || !!menuFor || viewers !== null;

  // ---- load an account's stories when the account changes ----
  useEffect(() => {
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load this account's stories
    setLoading(true);
    setFailed(false);
    setStories([]);
    void supabase
      .from('profiles')
      .select('display_name, handle, avatar_url')
      .eq('id', currentUserId)
      .maybeSingle()
      .then(({ data }) => {
        if (!alive || !data) return;
        setOwnerName(data.display_name ?? data.handle);
        setOwnerHandle(data.handle);
        setOwnerAvatar(data.avatar_url);
      });
    void getUserStories(currentUserId)
      .then((s) => {
        if (!alive) return;
        setStories(s);
        const firstUnviewed = s.findIndex((x) => !x.viewed && !x.is_self);
        setSeg(firstUnviewed >= 0 ? firstUnviewed : 0);
      })
      .catch(() => alive && setFailed(true))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [currentUserId, attempt]);

  // ---- video player for the current segment ----
  const player = useVideoPlayer(story?.media_type === 'video' ? story.media_url : null, (p) => {
    p.loop = false;
    p.muted = false;
    // Without this the player never reports where it is, so nothing would move on.
    p.timeUpdateEventInterval = 0.1;
  });

  const nextAccount = useCallback(() => {
    if (accountIndex < accounts.length - 1) setAccountIndex((i) => i + 1);
    else router.back();
  }, [accountIndex, accounts.length]);
  const prevAccount = useCallback(() => {
    if (accountIndex > 0) setAccountIndex((i) => i - 1);
  }, [accountIndex]);

  const advance = useCallback(() => {
    setSeg((s) => {
      if (s < stories.length - 1) return s + 1;
      // end of this account → next account (async via effect below)
      runOnJS(nextAccount)();
      return s;
    });
  }, [stories.length, nextAccount]);
  const back = useCallback(() => {
    setSeg((s) => {
      if (s > 0) return s - 1;
      runOnJS(prevAccount)();
      return s;
    });
  }, [prevAccount]);

  // ---- mark viewed: once per story, and only when there's something to record ----
  // (This used to live in the progress effect below, whose deps include `paused` —
  // every hold-to-pause and release re-sent the RPC, and it fired for stories already
  // viewed and for your own.)
  useEffect(() => {
    if (!story || loading || story.viewed || story.is_self) return;
    void markStoryViewed(story.id);
  }, [story, loading]);

  // ---- drive the segment: progress bar + auto-advance + prefetch ----
  useEffect(() => {
    if (!story || loading) return;
    // prefetch the next segment's media so it doesn't stall
    const nextStory = stories[seg + 1];
    if (nextStory?.media_type === 'image') void prefetchImage(nextStory.media_url);

    progress.value = 0;
    if (story.media_type === 'image') {
      if (!still)
        progress.value = withTiming(1, { duration: IMAGE_MS }, (f) => {
          if (f) runOnJS(advance)();
        });
      return () => cancelAnimation(progress);
    }
    return;
    // video handled by the timeUpdate effect below
  }, [story, loading, seg, stories, still, advance, progress]);

  // video playback → progress + advance on end
  useEffect(() => {
    if (!story || story.media_type !== 'video') return;
    if (still) {
      player.pause();
      return;
    }
    player.play();
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      advance();
    };
    const sub = player.addListener('timeUpdate', ({ currentTime }) => {
      const dur = Math.min(player.duration || MAX_VIDEO_MS / 1000, MAX_VIDEO_MS / 1000);
      progress.value = Math.min(1, currentTime / dur);
      if (currentTime >= dur) end();
    });
    const ended = player.addListener('playToEnd', end);
    return () => {
      sub.remove();
      ended.remove();
    };
  }, [story, still, player, advance, progress]);

  // ---- gestures ----
  const holdStart = useRef(0);
  const openReply = () => {
    if (story && !story.is_self) setReplyTo({ id: currentUserId, name: ownerName });
  };
  const pan = Gesture.Pan()
    .activeOffsetY([-18, 18])
    .activeOffsetX([-18, 18])
    .onEnd((e) => {
      'worklet';
      if (e.translationY > 100) runOnJS(router.back)();
      else if (e.translationY < -70) runOnJS(openReply)();
      else if (e.translationX < -60) runOnJS(nextAccount)();
      else if (e.translationX > 60) runOnJS(prevAccount)();
    });

  const onReplySend = async () => {
    const t = replyText.trim();
    if (!t || !replyTo || ask('over')) return;
    const to = replyTo;
    setReplyText('');
    setReplyTo(null);
    try {
      await replyToStory(to.id, t);
      Alert.alert('Sent', 'Your reply was sent as a message.');
    } catch (e) {
      Alert.alert(
        `Couldn’t send to ${to.name}`,
        messagingErrorText(e, 'They may not be taking messages, or you’re offline.'),
      );
    }
  };

  const openViewers = async () => {
    if (!story?.is_self) return;
    setPaused(true);
    setViewers(await getStoryViewers(story.id).catch(() => []));
  };

  const confirmDelete = async () => {
    if (!story?.is_self) return;
    const id = story.id;
    setPaused(true);
    // `confirm` is cross-platform (window.confirm on web, native alert on device);
    // React Native's Alert.alert is a no-op on web, so the PWA needs this.
    const ok = await confirm('Delete story?', 'This removes it for everyone.', 'Delete');
    if (!ok) {
      setPaused(false);
      return;
    }
    try {
      await deleteStory(id);
    } catch {
      setPaused(false);
      await confirm('Could not delete', 'Please try again.', 'OK');
      return;
    }
    const remaining = stories.filter((s) => s.id !== id);
    if (remaining.length === 0) {
      router.back();
      return;
    }
    setSeg((s) => Math.min(s, remaining.length - 1));
    setStories(remaining);
    setPaused(false);
  };

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <GestureDetector gesture={pan}>
        <View style={StyleSheet.absoluteFill}>
          {loading || !story ? (
            <View style={styles.center}>
              {loading ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <ThemedText type="default" style={{ color: '#fff' }}>
                  {failed ? 'Couldn’t load this story. Tap to try again.' : 'This story is no longer available.'}
                </ThemedText>
              )}
            </View>
          ) : story.media_type === 'video' ? (
            <VideoView
              player={player}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
              nativeControls={false}
              pointerEvents="none"
            />
          ) : (
            <Image
              source={mediaSource(story.media_url)}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
              transition={120}
            />
          )}

          {story?.overlay_text ? (
            <View style={styles.overlayWrap} pointerEvents="none">
              <ThemedText type="title" style={styles.overlayText}>
                {story.overlay_text}
              </ThemedText>
            </View>
          ) : null}

          {/* tap zones + hold to pause */}
          <Pressable
            style={StyleSheet.absoluteFill}
            onPressIn={() => {
              if (!story) return;
              holdStart.current = Date.now();
              setPaused(true);
            }}
            onPressOut={() => {
              if (story) setPaused(false);
            }}
            // Not in onPressOut: that also fires when a swipe takes the touch over, so a
            // quick swipe counted as a tap and skipped on under the reply it opened.
            onPress={(e) => {
              if (!story) {
                if (failed) setAttempt((n) => n + 1);
                return;
              }
              if (Date.now() - holdStart.current >= 250) return;
              if (e.nativeEvent.locationX < W / 3) back();
              else advance();
            }}
          />
        </View>
      </GestureDetector>

      {/* Soft top fade so the bars, name and icons read on a white picture. */}
      <Svg
        style={[styles.topFade, { height: insets.top + 112 }]}
        width="100%"
        height={insets.top + 112}
        pointerEvents="none">
        <Defs>
          <LinearGradient id="storyTop" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#000" stopOpacity="0.55" />
            <Stop offset="0.65" stopColor="#000" stopOpacity="0.5" />
            <Stop offset="1" stopColor="#000" stopOpacity="0" />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#storyTop)" />
      </Svg>

      {/* progress segments */}
      <View style={[styles.bars, { top: insets.top + 6 }]} pointerEvents="none">
        {stories.map((s, i) => (
          <View key={s.id} style={styles.barTrack}>
            <BarFill state={i < seg ? 'done' : i === seg ? 'now' : 'next'} progress={progress} />
          </View>
        ))}
      </View>

      {/* header */}
      <View style={[styles.header, { top: insets.top + 16 }]}>
        {ownerAvatar ? (
          <Image source={{ uri: ownerAvatar }} style={styles.headerAvatar} contentFit="cover" />
        ) : (
          <View style={[styles.headerAvatar, { backgroundColor: '#444' }]} />
        )}
        <NameWithTick handle={ownerHandle} disc style={{ flex: 1 }}>
          <ThemedText type="smallBold" style={{ color: '#fff' }} numberOfLines={1}>
            {ownerName}
          </ThemedText>
        </NameWithTick>
        {story ? (
          <ThemedText type="small" style={{ color: 'rgba(255,255,255,0.8)' }}>
            {formatRelative(story.created_at)}
          </ThemedText>
        ) : null}
        {story?.is_self ? (
          <Pressable onPress={confirmDelete} hitSlop={8} accessibilityLabel="Delete story">
            <Ionicons name="trash-outline" size={21} color="#fff" />
          </Pressable>
        ) : (
          <Pressable
            onPress={() => setMenuFor({ id: currentUserId, name: ownerName })}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="More">
            <Ionicons name="ellipsis-horizontal" size={22} color="#fff" />
          </Pressable>
        )}
        <Pressable onPress={() => router.back()} hitSlop={8}>
          <Ionicons name="close" size={24} color="#fff" />
        </Pressable>
      </View>

      {/* footer: own → viewers; others → reply */}
      {story?.is_self ? (
        <View style={[styles.footerSelf, { bottom: insets.bottom + 16, gap: 18 }]}>
          <Pressable
            onPress={openViewers}
            hitSlop={8}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name="eye-outline" size={18} color="#fff" />
            <ThemedText type="small" style={{ color: '#fff' }}>
              Viewers
            </ThemedText>
          </Pressable>
          <Pressable
            hitSlop={8}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
            onPress={async () => {
              // Part 12C: add this story to a highlight (original audience kept).
              setPaused(true);
              try {
                const { getHighlights, addStoryToHighlight, createHighlight } =
                  await import('@/lib/showcase');
                const { data: u } = await (await import('@/lib/supabase')).supabase.auth.getUser();
                const hs = await getHighlights(u.user!.id);
                const add = async (hid: string) => {
                  await addStoryToHighlight(hid, story.id);
                  Alert.alert('Added to highlight');
                };
                if (hs.length === 0) {
                  const hid = await createHighlight('Highlights');
                  await add(hid);
                } else {
                  Alert.alert('Add to highlight', 'Pick a highlight', [
                    ...hs.slice(0, 4).map((h) => ({ text: h.name, onPress: () => void add(h.id) })),
                    { text: 'Cancel', style: 'cancel' as const },
                  ]);
                }
              } catch {
                Alert.alert("Couldn't add to highlight");
              } finally {
                setPaused(false);
              }
            }}>
            <Ionicons name="heart-circle-outline" size={18} color="#fff" />
            <ThemedText type="small" style={{ color: '#fff' }}>
              Highlight
            </ThemedText>
          </Pressable>
        </View>
      ) : (
        <Pressable
          onPress={openReply}
          style={[styles.replyPrompt, { bottom: insets.bottom + 16 }]}>
          <ThemedText type="small" style={{ color: 'rgba(255,255,255,0.9)' }}>
            Reply to {ownerName}…
          </ThemedText>
        </Pressable>
      )}

      {/* reply composer */}
      {replyTo ? (
        // Nothing behind it can be tapped while typing.
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setReplyTo(null)} accessibilityLabel="Cancel reply" />
      ) : null}
      {replyTo ? (
        <View
          style={[
            styles.replyBar,
            // Above the keyboard while typing; clear of the home indicator otherwise.
            { bottom: keyboard, paddingBottom: keyboard > 0 ? 10 : insets.bottom + 8 },
          ]}>
          <AppTextInput
            value={replyText}
            onChangeText={setReplyText}
            placeholder={`Reply to ${replyTo.name}`}
            // Typed by hand: no email or contact suggestions above the keyboard. A tapped
            // suggestion is how a login email ended up as a public comment.
            autoComplete="off"
            textContentType="none"
            placeholderTextColor="rgba(255,255,255,0.6)"
            style={styles.replyInput}
            autoFocus
          />
          <Pressable onPress={onReplySend} hitSlop={8} disabled={!replyText.trim()}>
            <Ionicons
              name="send"
              size={22}
              color={replyText.trim() ? theme.tint : 'rgba(255,255,255,0.5)'}
            />
          </Pressable>
        </View>
      ) : null}

      <ActionMenu
        visible={!!menuFor}
        options={[
          {
            label: `Report ${menuFor?.name ?? ''}`,
            onPress: async () => {
              if (!menuFor) return;
              try {
                await reportUser(menuFor.id, 'Inappropriate story');
                Alert.alert('Thanks', 'Reported.');
              } catch {
                Alert.alert('Couldn’t report', 'Check your connection and try again.');
              }
            },
          },
          {
            label: `Block ${menuFor?.name ?? ''}`,
            destructive: true,
            onPress: async () => {
              if (!menuFor) return;
              const who = menuFor;
              if (!(await confirm(`Block ${who.name}?`, 'You won’t see each other any more.', 'Block'))) return;
              try {
                await blockUser(who.id);
                router.back();
              } catch {
                Alert.alert('Couldn’t block', 'Check your connection and try again.');
              }
            },
          },
        ]}
        onClose={() => setMenuFor(null)}
      />

      {/* viewer list (own stories only, non-anonymous) */}
      {viewers ? (
        <Pressable
          style={styles.viewerBackdrop}
          onPress={() => {
            setViewers(null);
            setPaused(false);
          }}>
          <Pressable
            style={[
              styles.viewerSheet,
              { backgroundColor: theme.background, paddingBottom: insets.bottom + 12 },
            ]}>
            <ThemedText type="subtitle" style={{ padding: 14 }}>
              {viewers.length} {viewers.length === 1 ? 'view' : 'views'}
            </ThemedText>
            <ScrollView>
            {viewers.map((v) => (
              <Pressable
                key={v.viewer_id}
                accessibilityRole="button"
                onPress={() => router.push({ pathname: '/u/[handle]', params: { handle: v.handle } })}
                style={styles.viewerRow}>
                {v.avatar_url ? (
                  <Image
                    source={{ uri: v.avatar_url }}
                    style={styles.viewerAvatar}
                    contentFit="cover"
                  />
                ) : (
                  <View
                    style={[styles.viewerAvatar, { backgroundColor: theme.backgroundSelected }]}
                  />
                )}
                <View style={{ flex: 1 }}>
                  <NameWithTick handle={v.handle}>
                    <ThemedText type="smallBold" numberOfLines={1}>{v.display_name}</ThemedText>
                  </NameWithTick>
                  <ThemedText type="small" themeColor="textSecondary">
                    @{v.handle}
                  </ThemedText>
                </View>
                <ThemedText type="small" themeColor="textSecondary">
                  {formatRelative(v.viewed_at)}
                </ThemedText>
              </Pressable>
            ))}
            </ScrollView>
            {viewers.length === 0 ? (
              <ThemedText type="small" themeColor="textSecondary" style={{ padding: 14 }}>
                No views yet.
              </ThemedText>
            ) : null}
          </Pressable>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  overlayWrap: { position: 'absolute', top: '45%', left: 20, right: 20, alignItems: 'center' },
  overlayText: {
    color: '#fff',
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 6,
    textShadowOffset: { width: 0, height: 1 },
  },
  topFade: { position: 'absolute', top: 0, left: 0, right: 0 },
  bars: { position: 'absolute', left: 8, right: 8, flexDirection: 'row', gap: 3 },
  barTrack: {
    flex: 1,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.35)',
    overflow: 'hidden',
  },
  barFill: { height: 3, backgroundColor: '#fff' },
  header: {
    position: 'absolute',
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerAvatar: { width: 32, height: 32, borderRadius: 16 },
  footerSelf: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 999,
  },
  replyPrompt: {
    position: 'absolute',
    alignSelf: 'center',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
    backgroundColor: 'rgba(0,0,0,0.4)',
    borderRadius: 999,
  },
  replyBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    backgroundColor: 'rgba(0,0,0,0.85)',
  },
  replyInput: {
    flex: 1,
    color: '#fff',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.4)',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    fontSize: 15,
  },
  viewerBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  viewerSheet: { borderTopLeftRadius: 18, borderTopRightRadius: 18, maxHeight: H * 0.6 },
  viewerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  viewerAvatar: { width: 40, height: 40, borderRadius: 20 },
});
