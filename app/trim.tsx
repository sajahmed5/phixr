/* eslint-disable react-hooks/immutability, react-hooks/refs -- expo-video's player is a mutable
   controller by design, and the gesture callbacks read refs only when a finger moves. */
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useVideoPlayer, VideoView, type VideoThumbnail } from 'expo-video';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type AccessibilityActionEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { BRAND } from '@/constants/config';
import { clock, limitText, trimParams } from '@/lib/video-trim';

const FRAMES = 9;
const HANDLE = 18;
const MIN_SECONDS = 1;

type Range = { start: number; end: number };

/**
 * Choose the part of a picked video to keep, before the editor. Nothing is cut here: the
 * range travels with the video and is applied when it's sent.
 */
export default function TrimScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { uri, target, w, h, limit: limitParam, ms } = useLocalSearchParams<{
    uri: string;
    target?: string;
    w?: string;
    h?: string;
    limit?: string;
    ms?: string;
  }>();
  const limit = Number(limitParam) || 60;

  const [duration, setDuration] = useState(Number(ms) > 0 ? Number(ms) / 1000 : 0);
  const [range, setRange] = useState<Range | null>(
    Number(ms) > 0 ? { start: 0, end: Math.min(Number(ms) / 1000, limit) } : null,
  );
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [failed, setFailed] = useState(false);
  const [frames, setFrames] = useState<VideoThumbnail[]>([]);
  const [stripW, setStripW] = useState(0);
  const rangeRef = useRef(range);
  useEffect(() => {
    rangeRef.current = range;
  }, [range]);

  const player = useVideoPlayer(uri, (p) => {
    p.loop = true;
    p.muted = false;
    p.timeUpdateEventInterval = 0.1;
    p.play();
  });

  // Its real length and the strip of frames, once it has loaded.
  const asked = useRef(false);
  useEffect(() => {
    const load = () => {
      if (asked.current || !(player.duration > 0)) return;
      asked.current = true;
      const d = player.duration;
      setDuration(d);
      setRange((r) => (r ? { start: r.start, end: Math.min(r.end, d) } : { start: 0, end: Math.min(d, limit) }));
      const times = Array.from({ length: FRAMES }, (_, i) => ((i + 0.5) / FRAMES) * d);
      player
        .generateThumbnailsAsync(times, { maxWidth: 160, maxHeight: 160 })
        .then(setFrames)
        .catch(() => {}); // the strip stays plain; everything still works
    };
    load();
    const sub = player.addListener('statusChange', ({ status }) => {
      if (status === 'readyToPlay') load();
      if (status === 'error') setFailed(true);
    });
    return () => sub.remove();
  }, [player, limit]);

  useEffect(() => {
    const tick = player.addListener('timeUpdate', ({ currentTime }) => {
      const r = rangeRef.current;
      setPosition(currentTime);
      if (r && (currentTime >= r.end || currentTime < r.start - 0.5)) player.currentTime = r.start;
    });
    const state = player.addListener('playingChange', ({ isPlaying }) => setPlaying(isPlaying));
    return () => {
      tick.remove();
      state.remove();
    };
  }, [player]);

  // ---- dragging ----
  const inner = Math.max(1, stripW - HANDLE * 2);
  const toSeconds = (px: number) => (px / inner) * duration;
  const from = useRef<Range>({ start: 0, end: 0 });

  const move = (which: 'start' | 'end' | 'both', delta: number) => {
    const o = from.current;
    let { start, end } = o;
    if (which === 'both') {
      const d = Math.max(-o.start, Math.min(duration - o.end, delta));
      start += d;
      end += d;
    } else if (which === 'start') {
      start = Math.max(0, Math.min(o.end - MIN_SECONDS, o.start + delta));
      // Past the limit, the other end comes along.
      end = Math.min(o.end, start + limit);
    } else {
      end = Math.min(duration, Math.max(o.start + MIN_SECONDS, o.end + delta));
      start = Math.max(o.start, end - limit);
    }
    setRange({ start, end });
    // Show the edge being moved.
    player.currentTime = which === 'end' ? Math.max(start, end - 0.05) : start;
  };
  const pan = (which: 'start' | 'end' | 'both') =>
    Gesture.Pan()
      .runOnJS(true)
      .hitSlop(which === 'both' ? undefined : { left: 12, right: 12, top: 10, bottom: 10 })
      .onBegin(() => {
        if (rangeRef.current) from.current = rangeRef.current;
        player.pause();
      })
      .onUpdate((e) => move(which, toSeconds(e.translationX)))
      .onFinalize(() => {
        if (rangeRef.current) player.currentTime = rangeRef.current.start;
        player.play();
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuilt when the scale changes
  const gestures = useMemo(() => ({ start: pan('start'), end: pan('end'), both: pan('both') }), [stripW, duration]);
  const nudge = (which: 'start' | 'end') => (e: AccessibilityActionEvent) => {
    if (!range) return;
    from.current = range;
    move(which, e.nativeEvent.actionName === 'increment' ? 1 : -1);
  };

  const next = () => {
    if (!range) return;
    player.pause();
    const whole = range.start < 0.1 && range.end > duration - 0.1;
    const trim = whole && duration <= limit + 0.5 ? undefined : { startMs: range.start * 1000, endMs: range.end * 1000 };
    if (target === 'story') {
      router.replace({ pathname: '/story/create', params: { uri, type: 'video', ...trimParams(trim) } });
      return;
    }
    router.replace({
      pathname: '/edit',
      params: { uri, target, type: 'video', ...(w ? { w } : {}), ...(h ? { h } : {}), ...trimParams(trim) },
    });
  };

  const x = (s: number) => (duration > 0 ? (s / duration) * inner : 0);

  return (
    <View style={[styles.fill, { paddingTop: insets.top, paddingBottom: insets.bottom + 12 }]}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10} accessibilityRole="button">
          <ThemedText style={styles.white}>Cancel</ThemedText>
        </Pressable>
        <ThemedText type="smallBold" style={styles.title}>
          Trim
        </ThemedText>
        <Pressable onPress={next} disabled={!range || failed} hitSlop={10} accessibilityRole="button">
          <ThemedText type="smallBold" style={[styles.next, (!range || failed) && styles.dim]}>
            Next
          </ThemedText>
        </Pressable>
      </View>

      <Pressable
        style={styles.video}
        onPress={() => (playing ? player.pause() : player.play())}
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Pause' : 'Play'}>
        {failed ? (
          <ThemedText style={styles.white}>This video can&apos;t be opened. Pick another.</ThemedText>
        ) : (
          <>
            <VideoView
              player={player}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
              nativeControls={false}
              pointerEvents="none"
            />
            {playing ? null : (
              <View style={styles.play} pointerEvents="none">
                <Ionicons name="play" size={30} color="#fff" />
              </View>
            )}
          </>
        )}
      </Pressable>

      {range ? (
        <>
          <View style={styles.times}>
            <ThemedText type="small" style={styles.white}>
              {clock(range.start)}
            </ThemedText>
            <ThemedText type="smallBold" style={styles.next}>
              {clock(Math.round(range.end - range.start))} selected
            </ThemedText>
            <ThemedText type="small" style={styles.white}>
              {clock(range.end)}
            </ThemedText>
          </View>
          <View style={styles.stripWrap}>
            <View style={styles.strip} onLayout={(e) => setStripW(e.nativeEvent.layout.width)}>
              <View style={styles.frames}>
                {Array.from({ length: FRAMES }, (_, i) =>
                  frames[i] ? (
                    <Image key={i} source={frames[i]} style={styles.frame} contentFit="cover" />
                  ) : (
                    <View key={i} style={[styles.frame, styles.blank]} />
                  ),
                )}
              </View>
              {stripW > 0 ? (
                <>
                  <View style={[styles.shade, { left: HANDLE, width: x(range.start) }]} />
                  <View style={[styles.shade, { left: HANDLE + x(range.end), right: HANDLE }]} />
                  <GestureDetector gesture={gestures.both}>
                    <View
                      style={[styles.keep, { left: HANDLE + x(range.start), width: x(range.end - range.start) }]}
                    />
                  </GestureDetector>
                  <View
                    pointerEvents="none"
                    style={[
                      styles.playhead,
                      { left: HANDLE + x(Math.max(range.start, Math.min(range.end, position))) - 1 },
                    ]}
                  />
                  <GestureDetector gesture={gestures.start}>
                    <View
                      style={[styles.handle, styles.handleL, { left: x(range.start) }]}
                      accessible
                      accessibilityRole="adjustable"
                      accessibilityLabel="Start"
                      accessibilityValue={{ text: clock(range.start) }}
                      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                      onAccessibilityAction={nudge('start')}>
                      <View style={styles.grip} />
                    </View>
                  </GestureDetector>
                  <GestureDetector gesture={gestures.end}>
                    <View
                      style={[styles.handle, styles.handleR, { left: HANDLE + x(range.end) }]}
                      accessible
                      accessibilityRole="adjustable"
                      accessibilityLabel="End"
                      accessibilityValue={{ text: clock(range.end) }}
                      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                      onAccessibilityAction={nudge('end')}>
                      <View style={styles.grip} />
                    </View>
                  </GestureDetector>
                </>
              ) : null}
            </View>
          </View>
        </>
      ) : null}
      <ThemedText type="small" style={styles.hint}>
        Drag the ends. Up to {limitText(limit)}.
      </ThemedText>
    </View>
  );
}

const STRIP_H = 58;
const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000' },
  header: {
    height: 52,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  white: { color: '#fff' },
  title: { color: '#fff', fontSize: 16 },
  next: { color: BRAND.accent },
  dim: { opacity: 0.4 },
  video: { flex: 1, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  play: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 4,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  times: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 18 + HANDLE,
    marginBottom: 8,
  },
  stripWrap: { paddingHorizontal: 18 },
  strip: { height: STRIP_H },
  frames: {
    position: 'absolute',
    left: HANDLE,
    right: HANDLE,
    top: 3,
    bottom: 3,
    flexDirection: 'row',
    overflow: 'hidden',
    borderRadius: 4,
  },
  frame: { flex: 1 },
  blank: { backgroundColor: '#2a2a2a' },
  shade: { position: 'absolute', top: 3, bottom: 3, backgroundColor: 'rgba(0,0,0,0.65)' },
  keep: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderTopWidth: 3,
    borderBottomWidth: 3,
    borderColor: BRAND.accent,
  },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: '#fff' },
  handle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: HANDLE,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handleL: { borderTopLeftRadius: 8, borderBottomLeftRadius: 8 },
  handleR: { borderTopRightRadius: 8, borderBottomRightRadius: 8 },
  grip: { width: 3, height: 20, borderRadius: 2, backgroundColor: '#fff' },
  hint: { color: 'rgba(255,255,255,0.7)', textAlign: 'center', marginTop: 14 },
});
