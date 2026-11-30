import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/constants/config';
import { useAuth } from '@/lib/auth-context';
import { discardSavedPost, getSavedPost, savedAgo, type SavedPost } from '@/lib/saved-post';
import type { PickedMedia } from '@/lib/upload';
import { useUpload } from '@/lib/upload-manager';
import { BASE_VIDEO_SECONDS, canTrim, limitText, STORY_SECONDS, videoLimitSeconds } from '@/lib/video-trim';

const MAX_STORY_MS = STORY_SECONDS * 1000;
const FOCUS_SIZE = 72;
const CAMERA_VIDEO_BITRATE = 5_000_000;

export default function CameraScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { profile, user } = useAuth();
  const { begin } = useUpload();
  const { dest } = useLocalSearchParams<{ dest?: string }>();

  // A post the user saved for later (personal accounts; lib/saved-post), offered back
  // as "Continue your post". Re-read each time the camera comes into view.
  const [saved, setSaved] = useState<SavedPost | null>(null);
  const userId = user?.id;
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      if (userId) {
        void getSavedPost(userId)
          .then((p) => alive && setSaved(p))
          .catch(() => {});
      }
      return () => {
        alive = false;
      };
    }, [userId]),
  );
  // A minute for everyone; longer for established adult accounts (the server decides).
  const [postLimit, setPostLimit] = useState(BASE_VIDEO_SECONDS);
  useEffect(() => {
    let alive = true;
    void videoLimitSeconds(userId)
      .then((n) => alive && setPostLimit(n))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [userId]);
  const continueSaved = useCallback(() => {
    if (!saved) return;
    begin(
      saved.media[0],
      { visibility: saved.draft.visibility },
      saved.media.slice(1),
      saved.overlays,
      { id: saved.compId, draft: saved.draft },
    );
    router.push('/compose');
  }, [saved, begin, router]);
  const discardSaved = useCallback(() => {
    if (!saved || !userId) return;
    const uid = userId;
    Alert.alert('Delete your saved post?', "It's only on this phone, so it can't be brought back.", [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setSaved(null);
          void discardSavedPost(uid, saved.compId);
        },
      },
    ]);
  }, [saved, userId]);

  // Capture destination: a normal post, or a 24h story (entered from the rail's +).
  const [target, setTarget] = useState<'post' | 'story'>('post');
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync target to the route param
    setTarget(dest === 'story' ? 'story' : 'post');
  }, [dest]);

  const [camPerm, requestCam] = useCameraPermissions();
  const [micPerm, requestMic] = useMicrophonePermissions();

  const cameraRef = useRef<CameraView>(null);
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  const [flash, setFlash] = useState<'off' | 'on'>('off');
  const [mode, setMode] = useState<'picture' | 'video'>('picture');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recProgress, setRecProgress] = useState(0); // 0..1 of the 60s cap
  const recTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const recStart = useRef<number>(0);

  // Pinch-to-zoom (#24, #25). CameraView's zoom is 0..1; we cap at 0.5 because the top
  // half of the range is unusably shaky digital zoom on most devices. JS-thread gesture
  // on purpose — this file's editor cousins crashed twice on UI-thread worklets.
  const [zoom, setZoom] = useState(0);
  const [zoomStart, setZoomStart] = useState(0);
  const pinchZoom = useMemo(
    () =>
      Gesture.Pinch()
        .runOnJS(true)
        .onBegin(() => setZoomStart(zoom))
        .onUpdate((e) => {
          // scale 1→~3 maps to +0..+0.5 of zoom range; pinching in reverses it.
          setZoom(Math.max(0, Math.min(0.5, zoomStart + (e.scale - 1) * 0.25)));
        }),
    [zoom, zoomStart],
  );

  // Tap to focus (#98): focus and exposure follow the tapped spot (expo-camera is
  // patched with focusAt — patches/expo-camera+57.0.6.patch). A square marks the spot.
  const [focusMark, setFocusMark] = useState<{ x: number; y: number; key: number } | null>(null);
  const [focusAnim] = useState(() => new Animated.Value(0));
  const focusScale = useMemo(
    () => focusAnim.interpolate({ inputRange: [0, 1], outputRange: [1.4, 1] }),
    [focusAnim],
  );
  const focusAt = useCallback(
    (x: number, y: number) => {
      void cameraRef.current?.focusAt?.(x, y)?.catch(() => {});
      setFocusMark({ x, y, key: Date.now() });
      focusAnim.stopAnimation();
      focusAnim.setValue(0);
      Animated.sequence([
        Animated.timing(focusAnim, { toValue: 1, duration: 180, useNativeDriver: true }),
        Animated.delay(700),
        Animated.timing(focusAnim, { toValue: 0, duration: 300, useNativeDriver: true }),
      ]).start();
    },
    [focusAnim],
  );
  const tapFocus = useMemo(
    () =>
      Gesture.Tap()
        .runOnJS(true)
        .maxDuration(400)
        // eslint-disable-next-line react-hooks/refs -- runs on a tap, not during render
        .onEnd((e, ok) => {
          if (ok) focusAt(e.x, e.y);
        }),
    [focusAt],
  );
  const previewGestures = useMemo(() => Gesture.Race(pinchZoom, tapFocus), [pinchZoom, tapFocus]);

  // The camera preview goes black after the app is backgrounded (or the tab is left) unless
  // CameraView is remounted. Mount it only while the screen is focused AND the app is in the
  // foreground, so returning to the camera always shows a live preview.
  const [isFocused, setIsFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      return () => setIsFocused(false);
    }, []),
  );
  const [appActive, setAppActive] = useState(true);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAppActive(s === 'active'));
    return () => sub.remove();
  }, []);
  const cameraLive = isFocused && appActive;

  const startNewComposition = useCallback(
    (media: PickedMedia, picked?: { durationMs?: number }) => {
      // A video from the library: choose the part to keep first.
      if (media.type === 'video' && picked && canTrim) {
        router.push({
          pathname: '/trim',
          params: {
            uri: media.uri,
            target,
            limit: String(target === 'story' ? STORY_SECONDS : postLimit),
            ...(picked.durationMs ? { ms: String(Math.round(picked.durationMs)) } : {}),
            ...(media.width != null ? { w: String(media.width) } : {}),
            ...(media.height != null ? { h: String(media.height) } : {}),
          },
        });
        return;
      }
      // Everything goes through the shared editor first on native. Images burn their
      // edits into the export; POST videos keep text/stickers as data drawn at playback
      // (filters/draw stay photo-only — those need a re-encode). Story videos keep their
      // own lightweight overlay in /story/create. On web the editor (Skia/CanvasKit)
      // isn't wired up, so everything skips straight through.
      if (media.type === 'video' && target === 'post' && Platform.OS !== 'web') {
        router.push({
          pathname: '/edit',
          params: {
            uri: media.uri,
            target,
            type: 'video',
            ...(media.width != null ? { w: String(media.width) } : {}),
            ...(media.height != null ? { h: String(media.height) } : {}),
          },
        });
        return;
      }
      if (media.type === 'image' && Platform.OS !== 'web') {
        router.push({
          pathname: '/edit',
          params: {
            uri: media.uri,
            target,
            ...(media.width != null ? { w: String(media.width) } : {}),
            ...(media.height != null ? { h: String(media.height) } : {}),
            ...(media.gps ? { lat: String(media.gps.latitude), lon: String(media.gps.longitude) } : {}),
          },
        });
        return;
      }
      if (target === 'story') {
        router.push({ pathname: '/story/create', params: { uri: media.uri, type: media.type } });
        return;
      }
      begin(media, { visibility: profile?.is_private ? 'private' : 'public' });
      router.push('/compose');
    },
    [target, postLimit, begin, profile?.is_private, router],
  );

  // Multiple gallery picks → carousel post. Skips the single-image editor and goes
  // straight to compose; the first selection is the cover.
  const startMultiComposition = useCallback(
    (items: PickedMedia[]) => {
      begin(items[0], { visibility: profile?.is_private ? 'private' : 'public' }, items.slice(1));
      router.push('/compose');
    },
    [begin, profile?.is_private, router],
  );

  const clearTimer = useCallback(() => {
    if (recTimer.current) clearInterval(recTimer.current);
    recTimer.current = null;
    setRecProgress(0);
  }, []);
  useEffect(() => () => clearTimer(), [clearTimer]);

  const capturePhoto = useCallback(async () => {
    if (!cameraRef.current || busy) return;
    setBusy(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.9 });
      if (photo?.uri) {
        startNewComposition({
          uri: photo.uri,
          type: 'image',
          mime: 'image/jpeg',
          fileName: 'capture.jpg',
          width: photo.width,
          height: photo.height,
        });
      }
    } finally {
      setBusy(false);
    }
  }, [busy, startNewComposition]);

  const startRecording = useCallback(async () => {
    if (!cameraRef.current || recording) return;
    if (!micPerm?.granted) await requestMic();
    const videoMaxMs = target === 'story' ? MAX_STORY_MS : postLimit * 1000;
    setRecording(true);
    recStart.current = Date.now();
    recTimer.current = setInterval(() => {
      setRecProgress(Math.min(1, (Date.now() - recStart.current) / videoMaxMs));
    }, 100);
    try {
      // maxDuration is the HARD cap — recording stops itself at the limit.
      // iOS only applies videoBitrate when the codec is named explicitly.
      const video = await cameraRef.current.recordAsync({
        maxDuration: videoMaxMs / 1000,
        ...(Platform.OS === 'ios' ? { codec: 'avc1' as const } : {}),
      });
      if (video?.uri) {
        startNewComposition({
          uri: video.uri,
          type: 'video',
          mime: 'video/mp4',
          fileName: 'capture.mp4',
        });
      } else if (Platform.OS === 'web') {
        Alert.alert(
          'Video',
          "In-app recording isn't supported in this browser. Tap the gallery icon (bottom-left) to upload a video from your device instead.",
        );
      }
    } catch {
      Alert.alert(
        'Video',
        Platform.OS === 'web'
          ? "In-app recording isn't supported in this browser. Tap the gallery icon (bottom-left) to upload a video instead."
          : "Couldn't record video. Please try again.",
      );
    } finally {
      setRecording(false);
      clearTimer();
    }
  }, [recording, micPerm?.granted, requestMic, startNewComposition, clearTimer, target, postLimit]);

  const stopRecording = useCallback(() => {
    if (recording) cameraRef.current?.stopRecording();
  }, [recording]);

  // ---- Permission gate: explain BEFORE requesting; offer Settings if blocked. ----
  if (!camPerm) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={BRAND.accent} />
      </View>
    );
  }
  if (!camPerm.granted) {
    const blocked = !camPerm.canAskAgain;
    return (
      <View style={[styles.center, styles.explain]}>
        <StatusBar style="light" />
        {/* The tab bar is hidden on the camera, so this screen needs its own way out. */}
        <View style={[styles.permClose, { top: insets.top + 8 }]}>
          <IconButton name="close" onPress={() => router.back()} />
        </View>
        <Ionicons name="camera-outline" size={56} color="#fff" />
        <ThemedText type="subtitle" style={styles.explainText}>
          Camera access
        </ThemedText>
        <ThemedText type="default" style={styles.explainBody}>
          Phixr needs your camera to capture photos and videos to post. We only use it while
          you&apos;re on this screen.
        </ThemedText>
        {blocked ? (
          <>
            <ThemedText type="small" style={styles.explainBody}>
              Camera access is turned off. Enable it in Settings to continue.
            </ThemedText>
            <Button title="Open Settings" onPress={() => Linking.openSettings()} />
          </>
        ) : (
          <Button
            title="Enable camera"
            onPress={async () => {
              await requestCam();
              await requestMic();
            }}
          />
        )}
        <ThemedText type="small" style={styles.explainBody}>
          Or pick something you&apos;ve already shot:
        </ThemedText>
        <Button
          title={target === 'post' ? 'Choose from library (up to 5)' : 'Choose from library'}
          variant="secondary"
          onPress={() =>
            pickFromLibrary(startNewComposition, startMultiComposition, target === 'post', setBusy)
          }
        />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {cameraLive ? (
        <GestureDetector gesture={previewGestures}>
          <View style={StyleSheet.absoluteFill}>
            <CameraView
              ref={cameraRef}
              style={StyleSheet.absoluteFill}
              facing={facing}
              flash={flash}
              mode={mode}
              zoom={zoom}
              // 1080p at 5 Mbps: a 60 s clip ≈ 40 MB, inside the pipeline's 45 MB limit
              // (4K recordings blew past it). Upload still compresses, this just
              // avoids recording far more than we can keep.
              videoQuality="1080p"
              videoBitrate={CAMERA_VIDEO_BITRATE}
            />
            {focusMark ? (
              <Animated.View
                key={focusMark.key}
                pointerEvents="none"
                style={[
                  styles.focusSquare,
                  {
                    left: focusMark.x - FOCUS_SIZE / 2,
                    top: focusMark.y - FOCUS_SIZE / 2,
                    opacity: focusAnim,
                    transform: [
                      { scale: focusScale },
                    ],
                  },
                ]}
              />
            ) : null}
            {zoom > 0.005 ? (
              <View style={[styles.zoomPill, { top: insets.top + 64 }]} pointerEvents="none">
                <ThemedText type="small" style={{ color: '#fff', fontWeight: '700' }}>
                  {(1 + zoom * 4).toFixed(1)}x
                </ThemedText>
              </View>
            ) : null}
          </View>
        </GestureDetector>
      ) : (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: '#000' }]} />
      )}

      <StatusBar style="light" />
      {/* Top controls */}
      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        {/* Equal-flex sides so the Post/Story toggle is centred on the SCREEN. With
            space-between it drifted left, because there's one button here and two
            opposite. */}
        <View style={styles.topSide}>
          <IconButton name="close" onPress={() => router.back()} />
        </View>
        <View style={styles.destToggle}>
          {(['post', 'story'] as const).map((t) => (
            <Pressable
              key={t}
              onPress={() => !recording && setTarget(t)}
              style={[
                styles.destTab,
                target === t && { backgroundColor: 'rgba(255,255,255,0.9)' },
              ]}>
              <ThemedText
                type="small"
                style={{ color: target === t ? '#000' : '#fff', fontWeight: '700' }}>
                {t === 'post' ? 'Post' : 'Story'}
              </ThemedText>
            </Pressable>
          ))}
        </View>
        <View style={styles.topRight}>
          <IconButton
            name={flash === 'on' ? 'flash' : 'flash-off'}
            onPress={() => setFlash((f) => (f === 'on' ? 'off' : 'on'))}
          />
          <IconButton
            name="camera-reverse-outline"
            onPress={() => setFacing((f) => (f === 'back' ? 'front' : 'back'))}
          />
        </View>
      </View>

      {recording ? (
        <View style={[styles.recPill, { top: insets.top + 60 }]}>
          <View style={styles.recDot} />
          <ThemedText type="small" style={styles.recText}>
            {Math.ceil((recProgress * (target === 'story' ? MAX_STORY_MS : postLimit * 1000)) / 1000)}s /{' '}
            {target === 'story' ? STORY_SECONDS : postLimit}s
          </ThemedText>
        </View>
      ) : null}

      {/* Bottom controls */}
      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 24 }]}>
        {saved && target === 'post' && !recording ? (
          <View style={styles.savedCard}>
            <Pressable
              onPress={continueSaved}
              style={styles.savedMain}
              accessibilityRole="button"
              accessibilityLabel="Continue your saved post">
              {saved.media[0].type === 'image' ? (
                <Image source={{ uri: saved.media[0].uri }} style={styles.savedThumb} contentFit="cover" />
              ) : (
                <View style={[styles.savedThumb, styles.savedThumbVideo]}>
                  <Ionicons name="videocam" size={20} color="#fff" />
                </View>
              )}
              <View style={styles.savedText}>
                <ThemedText type="smallBold" style={{ color: '#fff' }}>
                  Continue your post
                </ThemedText>
                <ThemedText type="small" style={{ color: 'rgba(255,255,255,0.75)' }} numberOfLines={1}>
                  {saved.draft.caption.trim() || 'Saved'} · {savedAgo(saved.savedAt)}
                </ThemedText>
              </View>
              <Ionicons name="chevron-forward" size={18} color="#fff" />
            </Pressable>
            <Pressable
              onPress={discardSaved}
              hitSlop={8}
              style={styles.savedClose}
              accessibilityRole="button"
              accessibilityLabel="Delete saved post">
              <Ionicons name="close" size={18} color="#fff" />
            </Pressable>
          </View>
        ) : null}
        <View style={styles.modeRow}>
          <ModeTab
            label="Photo"
            active={mode === 'picture'}
            onPress={() => !recording && setMode('picture')}
          />
          <ModeTab
            label="Video"
            active={mode === 'video'}
            onPress={() => !recording && setMode('video')}
          />
        </View>
        {target === 'post' ? (
          <ThemedText type="small" style={styles.multiHint}>
            Pick up to 5 from your library for a carousel
          </ThemedText>
        ) : null}
        <View style={styles.shutterRow}>
          <IconButton
            name="images-outline"
            onPress={() =>
              pickFromLibrary(
                startNewComposition,
                startMultiComposition,
                target === 'post',
                setBusy,
              )
            }
            disabled={recording}
          />
          <ShutterButton
            mode={mode}
            recording={recording}
            progress={recProgress}
            busy={busy}
            onPressPhoto={capturePhoto}
            onStartVideo={startRecording}
            onStopVideo={stopRecording}
          />
          <View style={styles.spacer} />
        </View>
        <ThemedText type="small" style={styles.hint}>
          {mode === 'video'
            ? recording
              ? 'Tap to stop'
              : `Tap to record · up to ${limitText(target === 'story' ? STORY_SECONDS : postLimit)}`
            : 'Tap to capture'}
        </ThemedText>
      </View>
    </View>
  );
}

/** The photo's own position, if it has one. */
function photoGps(exif: Record<string, unknown> | null | undefined): { latitude: number; longitude: number } | undefined {
  const lat = Number(exif?.GPSLatitude);
  const lon = Number(exif?.GPSLongitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return {
    latitude: exif?.GPSLatitudeRef === 'S' ? -Math.abs(lat) : lat,
    longitude: exif?.GPSLongitudeRef === 'W' ? -Math.abs(lon) : lon,
  };
}

async function pickFromLibrary(
  onPicked: (m: PickedMedia, picked: { durationMs?: number }) => void,
  onPickedMulti: (items: PickedMedia[]) => void,
  allowMultiple: boolean,
  setBusy: (b: boolean) => void,
) {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    if (!perm.canAskAgain) Linking.openSettings();
    return;
  }
  setBusy(true);
  try {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images', 'videos'],
      quality: 0.9,
      // Where the photo was taken, for suggesting its place. The editor's copy loses it.
      exif: true,
      // Carousel: pick up to 5 for a post; other targets stay single-select.
      allowsMultipleSelection: allowMultiple,
      selectionLimit: 5,
      orderedSelection: true,
    });
    if (res.canceled || !res.assets?.length) return;
    // Checked before anything is uploaded.
    const limit = allowMultiple ? BASE_VIDEO_SECONDS : STORY_SECONDS;
    const alone = res.assets.length === 1;
    const assets = res.assets.filter(
      // One on its own can be trimmed to fit next.
      (a) => a.type !== 'video' || (alone && canTrim) || !a.duration || a.duration / 1000 <= limit + 0.5,
    );
    if (assets.length < res.assets.length) {
      Alert.alert(
        'Video too long',
        alone
          ? `${allowMultiple ? 'Videos' : 'Story videos'} are up to ${limit} seconds. Trim it in your photo app first.`
          : `Videos in a post with other things are up to ${limit} seconds. Pick it on its own to trim it.`,
      );
      if (assets.length === 0) return;
    }
    const toPicked = (a: (typeof res.assets)[number]): PickedMedia => {
      const type = a.type === 'video' ? 'video' : 'image';
      return {
        uri: a.uri,
        type,
        mime: a.mimeType ?? (type === 'video' ? 'video/mp4' : 'image/jpeg'),
        fileName: a.fileName ?? undefined,
        width: a.width,
        height: a.height,
        gps: photoGps(a.exif),
      };
    };
    if (assets.length > 1) {
      onPickedMulti(assets.slice(0, 5).map(toPicked));
      return;
    }
    onPicked(toPicked(assets[0]), { durationMs: assets[0].duration ?? undefined });
  } finally {
    setBusy(false);
  }
}

function IconButton({
  name,
  onPress,
  disabled,
}: {
  name: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={10}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.iconBtn, { opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}>
      <Ionicons name={name} size={26} color="#fff" />
    </Pressable>
  );
}

function ModeTab({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}>
      <ThemedText type="smallBold" style={{ color: active ? '#fff' : 'rgba(255,255,255,0.55)' }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

function ShutterButton({
  mode,
  recording,
  progress,
  busy,
  onPressPhoto,
  onStartVideo,
  onStopVideo,
}: {
  mode: 'picture' | 'video';
  recording: boolean;
  progress: number;
  busy: boolean;
  onPressPhoto: () => void;
  onStartVideo: () => void;
  onStopVideo: () => void;
}) {
  const isVideo = mode === 'video';
  // Tap to toggle recording — press-and-hold doesn't work on the web app (and is
  // fiddly on touch). Tap once to start, tap again to stop.
  const onPress = isVideo ? (recording ? onStopVideo : onStartVideo) : onPressPhoto;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        isVideo ? (recording ? 'Stop recording' : 'Start recording') : 'Capture photo'
      }
      onPress={onPress}
      disabled={busy}
      style={styles.shutterOuter}>
      <View style={[styles.shutterRing, recording && styles.shutterRingRecording]} />
      <View
        style={[
          styles.shutterInner,
          isVideo && styles.shutterInnerVideo,
          recording && styles.shutterInnerRecording,
        ]}
      />
      {recording ? <View style={[styles.progressArc, { opacity: 0.3 + progress * 0.7 }]} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  explain: { padding: 32, gap: 14 },
  explainText: { color: '#fff', textAlign: 'center' },
  explainBody: { color: 'rgba(255,255,255,0.8)', textAlign: 'center' },
  permClose: { position: 'absolute', left: 16 },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  zoomPill: {
    position: 'absolute',
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  topSide: { flex: 1, flexDirection: 'row', alignItems: 'flex-start' },
  topRight: { flex: 1, flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
  destToggle: {
    flexDirection: 'row',
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: 999,
    padding: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  // Equal width, or "Post" and "Story" give the selected pill two different sizes.
  destTab: { minWidth: 74, paddingVertical: 6, borderRadius: 999, alignItems: 'center' },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  recPill: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  recDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#ff4d4f' },
  recText: { color: '#fff' },
  bottomBar: { position: 'absolute', bottom: 0, left: 0, right: 0, alignItems: 'center', gap: 16 },
  modeRow: { flexDirection: 'row', gap: 24 },
  multiHint: { color: 'rgba(255,255,255,0.75)', textAlign: 'center' },
  shutterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '80%',
  },
  spacer: { width: 44 },
  shutterOuter: { width: 78, height: 78, alignItems: 'center', justifyContent: 'center' },
  shutterRing: {
    position: 'absolute',
    width: 78,
    height: 78,
    borderRadius: 39,
    borderWidth: 4,
    borderColor: '#fff',
  },
  shutterRingRecording: { borderColor: '#ff4d4f' },
  shutterInner: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#fff' },
  shutterInnerVideo: { backgroundColor: '#ff4d4f' },
  shutterInnerRecording: { width: 32, height: 32, borderRadius: 8 },
  progressArc: {
    position: 'absolute',
    width: 78,
    height: 78,
    borderRadius: 39,
    borderWidth: 4,
    borderColor: 'rgba(255,77,79,0.6)',
  },
  hint: { color: 'rgba(255,255,255,0.7)' },
  focusSquare: {
    position: 'absolute',
    width: FOCUS_SIZE,
    height: FOCUS_SIZE,
    borderWidth: 1.5,
    borderColor: '#FFD23F',
    borderRadius: 4,
  },
  savedCard: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '90%',
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.25)',
  },
  savedMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10 },
  savedThumb: { width: 44, height: 44, borderRadius: 8, backgroundColor: '#333' },
  savedThumbVideo: { alignItems: 'center', justifyContent: 'center' },
  savedText: { flex: 1 },
  savedClose: { paddingHorizontal: 14, paddingVertical: 14 },
});
