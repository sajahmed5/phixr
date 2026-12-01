/* eslint-disable react-hooks/immutability, react-hooks/refs -- expo-video's player is a mutable
   controller by design, and the gesture callbacks read refs only when a finger moves. */
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CommentSheet } from '@/components/comments/comment-sheet';
import { SensitiveCover } from '@/components/sensitive-cover';
import { ShareSheet } from '@/components/share-sheet';
import { ThemedText } from '@/components/themed-text';
import { ActionMenu } from '@/components/ui/action-menu';
import { Button } from '@/components/ui/button';
import { VideoOverlays } from '@/components/video-overlays';
import { BRAND } from '@/constants/config';
import { useAuth } from '@/lib/auth-context';
import { recordSwipe, undoSwipe } from '@/lib/deck';
import { getMuted, setMutedPreference, subscribeMute } from '@/lib/mute-preference';
import { getPostDetail, reportPost, type PostDetail } from '@/lib/posts';
import { confirmReported, POST_REPORT_REASONS } from '@/lib/reports';
import { cachedVideoUri } from '@/lib/video-cache';
import { parseVideoOverlays } from '@/lib/video-overlays';
import { clock } from '@/lib/video-trim';

/** Controls fade after this long without a touch. */
const HIDE_MS = 3_500;

/** A whole video, with a bar to skip through it. */
export default function WatchScreen() {
  const { id, from } = useLocalSearchParams<{ id: string; from?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [post, setPost] = useState<PostDetail | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');

  const load = useCallback(() => {
    if (!id) return;
    setStatus('loading');
    getPostDetail(id)
      .then((p) => {
        setPost(p);
        setStatus(p && p.media_type === 'video' ? 'ready' : 'missing');
      })
      .catch(() => setStatus('error'));
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount data-loader
    load();
  }, [load]);

  if (status === 'ready' && post) {
    return <Player post={post} start={Number(from) || 0} isOwn={post.user_id === user?.id} />;
  }
  return (
    <View style={[styles.fill, styles.center]}>
      <StatusBar style="light" />
      {status === 'loading' ? (
        <ActivityIndicator color="#fff" />
      ) : (
        <>
          <ThemedText style={styles.white}>
            {status === 'missing' ? 'This video isn’t available.' : 'Couldn’t load this video.'}
          </ThemedText>
          {status === 'error' ? <Button title="Try again" variant="secondary" onPress={load} /> : null}
        </>
      )}
      <Pressable
        onPress={() => router.back()}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Close"
        style={[styles.close, { top: insets.top + 10 }]}>
        <Ionicons name="close" size={26} color="#fff" />
      </Pressable>
    </View>
  );
}

function Player({ post, start, isOwn }: { post: PostDetail; start: number; isOwn: boolean }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const [revealed, setRevealed] = useState(!post.sensitive);
  const [position, setPosition] = useState(start);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [controls, setControls] = useState(true);
  const [touched, setTouched] = useState(0);
  const [muted, setMuted] = useState(getMuted());
  const [barW, setBarW] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [dir, setDir] = useState(post.my_direction);
  const [menu, setMenu] = useState<'more' | 'report' | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const overlays = useMemo(() => parseVideoOverlays(post.overlays), [post.overlays]);
  const wantPlay = useRef(true);
  const begun = useRef(false);

  const player = useVideoPlayer(null, (p) => {
    p.loop = false;
    p.muted = getMuted();
    p.timeUpdateEventInterval = 0.25;
  });

  useEffect(
    () =>
      subscribeMute((m) => {
        player.muted = m;
        setMuted(m);
      }),
    [player],
  );

  const open = focused && revealed && !commentsOpen && !shareOpen;
  useEffect(() => {
    if (!open) {
      player.pause();
      return;
    }
    if (begun.current) {
      if (wantPlay.current) player.play();
      return;
    }
    begun.current = true;
    player
      .replaceAsync(cachedVideoUri(post.media_url))
      .then(() => {
        if (start > 0) player.currentTime = start;
        if (wantPlay.current) player.play();
      })
      .catch(() => {
        begun.current = false;
        setFailed(true);
      });
  }, [open, player, post.media_url, start]);

  useEffect(() => {
    const subs = [
      player.addListener('timeUpdate', ({ currentTime }) => {
        setPosition(currentTime);
        if (player.duration > 0) setDuration(player.duration);
      }),
      player.addListener('playingChange', ({ isPlaying }) => setPlaying(isPlaying)),
      player.addListener('statusChange', ({ status }) => {
        setLoading(status === 'loading');
        if (status === 'error') setFailed(true);
        if (status === 'readyToPlay' && player.duration > 0) setDuration(player.duration);
      }),
      player.addListener('playToEnd', () => {
        wantPlay.current = false;
        setControls(true);
      }),
    ];
    const app = AppState.addEventListener('change', (s) => {
      if (s !== 'active') player.pause();
      else if (wantPlay.current && open) player.play();
    });
    return () => {
      subs.forEach((s) => s.remove());
      app.remove();
    };
  }, [player, open]);

  // Out of the way while it plays.
  useEffect(() => {
    if (!controls || !playing || dragging) return;
    const t = setTimeout(() => setControls(false), HIDE_MS);
    return () => clearTimeout(t);
  }, [controls, playing, dragging, touched]);
  const touch = () => setTouched((n) => n + 1);

  const toggle = () => {
    touch();
    if (playing) {
      wantPlay.current = false;
      player.pause();
      return;
    }
    wantPlay.current = true;
    if (duration > 0 && position >= duration - 0.3) player.currentTime = 0;
    player.play();
  };

  // Kept the same between renders: the clock ticks four times a second, and a new gesture
  // each time would drop the one in progress.
  const scrub = useMemo(() => {
    const seek = (px: number) => {
      if (!barW || !duration) return;
      const t = Math.max(0, Math.min(1, px / barW)) * duration;
      setPosition(t);
      player.currentTime = Math.min(t, duration - 0.1);
    };
    return Gesture.Pan()
      .runOnJS(true)
      .minDistance(0)
      .hitSlop({ top: 18, bottom: 18 })
      .onBegin((e) => {
        setDragging(true);
        player.pause();
        seek(e.x);
      })
      .onUpdate((e) => seek(e.x))
      .onFinalize(() => {
        setDragging(false);
        if (wantPlay.current) player.play();
      });
  }, [barW, duration, player]);

  const like = async () => {
    touch();
    const was = dir;
    const now = was === 'right' ? null : 'right';
    setDir(now);
    try {
      if (was) await undoSwipe(post.id);
      if (now) await recordSwipe(post.id, now);
    } catch {
      setDir(was);
    }
  };
  const report = (reason: string) =>
    reportPost(post.id, reason)
      .then(() => confirmReported(reason, { kind: 'post', id: post.id }))
      .catch(() => Alert.alert("Couldn't report", 'Please try again in a moment.'));

  const fraction = duration > 0 ? Math.min(1, position / duration) : 0;

  return (
    <View style={styles.fill}>
      <StatusBar style="light" hidden={!controls} />
      <Pressable
        style={styles.fill}
        onPress={() => {
          setControls((c) => !c);
          touch();
        }}
        accessibilityLabel={controls ? 'Hide the controls' : 'Show the controls'}
        onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
        <VideoView
          player={player}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          nativeControls={false}
          pointerEvents="none"
        />
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <VideoOverlays overlays={overlays} width={box.w} height={box.h} />
        </View>
      </Pressable>
      {!revealed ? <SensitiveCover onReveal={() => setRevealed(true)} /> : null}

      {failed ? (
        <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
          <ThemedText style={styles.white}>Couldn&apos;t play this video. Check your connection.</ThemedText>
        </View>
      ) : null}

      {controls || failed ? (
        <>
          <View style={[styles.top, { paddingTop: insets.top + 8 }]}>
            <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={26} color="#fff" />
            </Pressable>
            <Pressable
              onPress={() => router.push({ pathname: '/u/[handle]', params: { handle: post.handle } })}
              hitSlop={8}
              accessibilityRole="link"
              style={styles.who}>
              <ThemedText type="smallBold" style={styles.white} numberOfLines={1}>
                @{post.handle}
              </ThemedText>
            </Pressable>
            <Pressable onPress={() => setMenu('more')} hitSlop={12} accessibilityRole="button" accessibilityLabel="More">
              <Ionicons name="ellipsis-horizontal" size={24} color="#fff" />
            </Pressable>
          </View>

          {revealed && !failed ? (
            <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="box-none">
              {loading && wantPlay.current && !dragging ? (
                <ActivityIndicator color="#fff" size="large" />
              ) : (
                <Pressable
                  onPress={toggle}
                  hitSlop={16}
                  style={styles.play}
                  accessibilityRole="button"
                  accessibilityLabel={playing ? 'Pause' : 'Play'}>
                  <Ionicons name={playing ? 'pause' : 'play'} size={34} color="#fff" />
                </Pressable>
              )}
            </View>
          ) : null}

          <View style={[styles.bottom, { paddingBottom: insets.bottom + 14 }]}>
            <View style={styles.times}>
              <ThemedText type="small" style={styles.white}>
                {clock(position)}
              </ThemedText>
              <ThemedText type="small" style={styles.white}>
                {duration > 0 ? clock(duration) : ''}
              </ThemedText>
            </View>
            <GestureDetector gesture={scrub}>
              <View
                style={styles.barTouch}
                onLayout={(e) => setBarW(e.nativeEvent.layout.width)}
                accessible
                accessibilityRole="adjustable"
                accessibilityLabel="Position in the video"
                accessibilityValue={{ text: `${clock(position)} of ${clock(duration)}` }}
                accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                onAccessibilityAction={(e) =>
                  player.seekBy(e.nativeEvent.actionName === 'increment' ? 10 : -10)
                }>
                <View style={styles.bar}>
                  <View style={[styles.barFill, { width: `${fraction * 100}%` }]} />
                </View>
                <View
                  style={[styles.knob, dragging && styles.knobBig, { left: fraction * barW - (dragging ? 9 : 7) }]}
                />
              </View>
            </GestureDetector>
            <View style={styles.actions}>
              <Icon
                name={dir === 'right' ? 'heart' : 'heart-outline'}
                label={dir === 'right' ? 'Unlike' : 'Like'}
                tint={dir === 'right' ? BRAND.accent : '#fff'}
                disabled={isOwn}
                onPress={() => void like()}
              />
              <Icon name="chatbubble-outline" label="Comments" onPress={() => setCommentsOpen(true)} />
              <Icon name="paper-plane-outline" label="Share" onPress={() => setShareOpen(true)} />
              <Icon
                name={muted ? 'volume-mute' : 'volume-high'}
                label={muted ? 'Unmute' : 'Mute'}
                onPress={() => {
                  touch();
                  setMutedPreference(!muted);
                }}
              />
            </View>
          </View>
        </>
      ) : null}

      {commentsOpen ? (
        <CommentSheet
          postId={post.id}
          postOwnerId={post.user_id}
          onClose={() => setCommentsOpen(false)}
          onCountDelta={() => {}}
        />
      ) : null}
      {shareOpen ? (
        <ShareSheet
          post={{ id: post.id, caption: post.caption }}
          allowExternal={post.visibility === 'public'}
          onClose={() => setShareOpen(false)}
        />
      ) : null}
      <ActionMenu
        visible={menu === 'more'}
        options={[
          { label: 'See the post', onPress: () => router.push(`/post/${post.id}`) },
          ...(isOwn
            ? []
            : [{ label: 'Report', destructive: true, onPress: () => setMenu('report') }]),
        ]}
        onClose={() => setMenu(null)}
      />
      <ActionMenu
        visible={menu === 'report'}
        title="Report this post"
        options={POST_REPORT_REASONS.map((r) => ({ label: r, onPress: () => void report(r) }))}
        onClose={() => setMenu(null)}
      />
    </View>
  );
}

function Icon({
  name,
  label,
  onPress,
  tint = '#fff',
  disabled,
}: {
  name: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  tint?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={12}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({ opacity: disabled ? 0.35 : pressed ? 0.6 : 1 })}>
      <Ionicons name={name} size={26} color={tint} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000' },
  center: { alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  white: { color: '#fff' },
  close: { position: 'absolute', left: 16 },
  top: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    paddingBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  who: { flex: 1, alignItems: 'center' },
  play: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 18,
    paddingTop: 14,
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  times: { flexDirection: 'row', justifyContent: 'space-between' },
  barTouch: { height: 30, justifyContent: 'center' },
  bar: { height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)', overflow: 'hidden' },
  barFill: { height: 4, backgroundColor: BRAND.accent },
  knob: { position: 'absolute', width: 14, height: 14, borderRadius: 7, backgroundColor: '#fff' },
  knobBig: { width: 18, height: 18, borderRadius: 9 },
  actions: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: 8 },
});
