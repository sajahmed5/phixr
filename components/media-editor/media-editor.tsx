import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import {
  Canvas,
  ColorMatrix,
  Group,
  Image as SkiaImage,
  Path as SkiaPath,
  Skia,
  type SkImage,
} from '@shopify/react-native-skia';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BRAND } from '@/constants/config';

import { EditableOverlay, type Transform } from '@/components/media-editor/editable-overlay';
import { FILTERS, filterById } from '@/components/media-editor/filters';
import {
  BRUSH_SIZES,
  EMPTY_DOC,
  FONTS,
  nextId,
  PALETTE,
  STICKERS,
  type Stroke,
  type TextLayer,
} from '@/components/media-editor/types';
import { useEditorHistory } from '@/components/media-editor/use-editor-history';
import {
  PHIXR_STICKERS,
  STICKER_TABS,
  StickerGlyph,
  type StickerSet,
} from '@/components/stickers/phixr-stickers';
import { GifTray } from '@/components/media-editor/gif-tray';
import { ThemedText } from '@/components/themed-text';
import type { Gif } from '@/lib/giphy';
import { useKeyboardHeight } from '@/lib/use-keyboard-height';
import { exportEditedImage, type ExportedMedia } from '@/lib/media-editor';
import { useEditableImage } from '@/lib/use-editable-image';
import { useTrimmedLoop } from '@/lib/use-trimmed-loop';
import type { Trim } from '@/lib/video-trim';
import { toVideoOverlays, type VideoOverlay } from '@/lib/video-overlays';

type Tool = 'filter' | 'text' | 'sticker' | 'draw';

/** Filter preview tile size; the bordered swatch adds its 2pt border either side. */
const STICKER_TRAY_HEIGHT = 176; // two rows; the rest scrolls
const SWATCH = 44;

/**
 * The filter row, memoised. Each swatch is a live Skia canvas, so without this every
 * unrelated state change in the editor — selecting a layer, dragging one, adding a
 * sticker — re-rendered all of them. Only the loaded image and the active filter can
 * change what these look like.
 */
const FilterSwatches = memo(function FilterSwatches({
  image,
  activeId,
  onPick,
}: {
  image: SkImage | null;
  activeId: string;
  onPick: (id: string) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.rowPad}>
      {FILTERS.map((f) => (
        <Pressable key={f.id} style={styles.filterChip} onPress={() => onPick(f.id)}>
          {/* Was an empty bordered box, which told you nothing about the filter. */}
          <View
            style={[
              styles.filterSwatch,
              { borderColor: activeId === f.id ? BRAND.accent : '#333' },
            ]}>
            {image ? (
              <Canvas style={styles.filterSwatchCanvas}>
                <SkiaImage image={image} x={0} y={0} width={SWATCH} height={SWATCH} fit="cover">
                  {f.matrix ? <ColorMatrix matrix={f.matrix} /> : null}
                </SkiaImage>
              </Canvas>
            ) : null}
          </View>
          <Text style={[styles.chipLabel, activeId === f.id && styles.chipActive]}>{f.label}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
});

/** Build a Skia path from captured points (simple polyline; round-capped when stroked). */
function toPath(points: { x: number; y: number }[]) {
  const p = Skia.Path.Make();
  if (points.length > 0) {
    p.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) p.lineTo(points[i].x, points[i].y);
    if (points.length === 1) p.lineTo(points[0].x + 0.1, points[0].y + 0.1); // a dot
  }
  return p;
}

/**
 * Shared image editor for posts and stories. Filters run GPU-side (Skia ColorMatrix);
 * text/stickers are draggable/pinchable native overlays; drawing is Skia paths. Done →
 * flattens everything to a JPEG via makeImageFromView and hands the URI back.
 */
export function MediaEditor({
  uri,
  mediaType = 'image',
  mediaAspect,
  trim,
  onDone,
  onDoneVideo,
  onCancel,
}: {
  uri: string;
  /** Video renders a looping muted player under the overlays instead of a Skia image. */
  mediaType?: 'image' | 'video';
  /** width/height of the video, for canvas sizing (falls back to 9:16). */
  mediaAspect?: number;
  /** The part of the video that's kept. */
  trim?: Trim;
  onDone: (media: ExportedMedia) => void;
  /** Video path: overlays as normalised data — nothing is burned in. */
  onDoneVideo?: (overlays: VideoOverlay[]) => void;
  onCancel: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const isVideo = mediaType === 'video';
  const { image, failed } = useEditableImage(isVideo ? null : uri);
  // Muted looping preview. Only created for video (hook is cheap when source is null).
  const player = useVideoPlayer(isVideo ? uri : null, (p) => {
    p.loop = true;
    p.muted = true;
    p.play();
  });
  useTrimmedLoop(player, isVideo ? trim : undefined);
  const captureRef = useRef<View>(null);

  const { doc, update, undo, redo, canUndo, canRedo } = useEditorHistory(EMPTY_DOC);
  // Filters and drawing need a re-encode to survive on video, so they're photo-only.
  const [tool, setTool] = useState<Tool>(isVideo ? 'text' : 'filter');
  const [stickerTab, setStickerTab] = useState<StickerSet | 'emoji' | 'gifs'>('words');
  // GIFs only on video: a photo is flattened on Done, which would freeze a GIF.
  const stickerTabs = useMemo(
    () => (isVideo ? [...STICKER_TABS, { key: 'gifs' as const, label: 'GIFs' }] : STICKER_TABS),
    [isVideo],
  );
  const keyboard = useKeyboardHeight();
  // The tray opens to two rows; the handle expands it to most of the screen. Picking a
  // sticker closes it again. Each tab remembers how far you'd scrolled.
  const [stickersExpanded, setStickersExpanded] = useState(false);
  const stickerOffsets = useRef<Record<string, number>>({});
  const stickerScrollRef = useRef<ScrollView>(null);
  const stickerRestored = useRef<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // draw state
  const [brushColor, setBrushColor] = useState(PALETTE[0]);
  const [brushSize, setBrushSize] = useState(BRUSH_SIZES[1]);
  const [livePoints, setLivePoints] = useState<{ x: number; y: number }[]>([]);

  // text editor modal state
  const [textDraft, setTextDraft] = useState<{
    id: string | null;
    text: string;
    color: string;
    fontFamily: string;
  } | null>(null);

  // Fit the image into the available area, aspect-correct (no letterbox in the export).
  const topH = insets.top + 52;
  const bottomH = insets.bottom + 132;
  const areaW = winW;
  const areaH = Math.max(200, winH - topH - bottomH);
  const { cw, ch } = useMemo(() => {
    const aspect = isVideo ? mediaAspect || 9 / 16 : image ? image.width() / image.height() : 1;
    if (areaW / areaH > aspect) return { cw: areaH * aspect, ch: areaH };
    return { cw: areaW, ch: areaW / aspect };
  }, [isVideo, mediaAspect, image, areaW, areaH]);

  const filterMatrix = filterById(doc.filterId).matrix;

  // --- edit operations (each commits a new doc) ---
  const setFilter = useCallback((id: string) => update((d) => ({ ...d, filterId: id })), [update]);

  const addSticker = useCallback(
    (emoji: string) =>
      update((d) => ({
        ...d,
        layers: [
          ...d.layers,
          { id: nextId('st'), kind: 'sticker', emoji, x: cw / 2, y: ch / 2, scale: 1, rotation: 0 },
        ],
      })),
    [update, cw, ch],
  );
  const pickGif = useCallback(
    (gif: Gif) => {
      Keyboard.dismiss();
      update((d) => ({
        ...d,
        layers: [
          ...d.layers,
          {
            id: nextId('gif'),
            kind: 'gif',
            url: gif.url,
            aspect: gif.width / gif.height,
            x: cw / 2,
            y: ch / 2,
            scale: 1,
            rotation: 0,
          },
        ],
      }));
      setStickersExpanded(false);
    },
    [update, cw, ch],
  );
  // Picking from the tray places the sticker and folds an expanded tray away.
  const pickSticker = useCallback(
    (glyph: string) => {
      addSticker(glyph);
      setStickersExpanded(false);
    },
    [addSticker],
  );

  const commitTransform = useCallback(
    (id: string, t: Transform) =>
      update((d) => {
        const cur = d.layers.find((l) => l.id === id);
        // Same values → return the doc unchanged, which useEditorHistory treats as a
        // no-op. The three gestures all commit on end and usually agree.
        if (
          cur &&
          cur.x === t.x &&
          cur.y === t.y &&
          cur.scale === t.scale &&
          cur.rotation === t.rotation
        ) {
          return d;
        }
        return { ...d, layers: d.layers.map((l) => (l.id === id ? { ...l, ...t } : l)) };
      }),
    [update],
  );

  const deleteLayer = useCallback(
    (id: string) => {
      setSelected(null);
      update((d) => ({ ...d, layers: d.layers.filter((l) => l.id !== id) }));
    },
    [update],
  );

  const saveText = useCallback(() => {
    if (!textDraft) return;
    const { id, text, color, fontFamily } = textDraft;
    const trimmed = text.trim();
    setTextDraft(null);
    if (!trimmed) {
      if (id) deleteLayer(id);
      return;
    }
    update((d) => {
      if (id) {
        return {
          ...d,
          layers: d.layers.map((l) =>
            l.id === id && l.kind === 'text' ? { ...l, text: trimmed, color, fontFamily } : l,
          ),
        };
      }
      const layer: TextLayer = {
        id: nextId('tx'),
        kind: 'text',
        text: trimmed,
        color,
        fontFamily,
        x: cw / 2,
        y: ch / 2,
        scale: 1,
        rotation: 0,
      };
      return { ...d, layers: [...d.layers, layer] };
    });
  }, [textDraft, update, deleteLayer, cw, ch]);

  const commitStroke = useCallback(
    (points: { x: number; y: number }[]) => {
      if (points.length === 0) return;
      const stroke: Stroke = { id: nextId('dr'), color: brushColor, width: brushSize, points };
      update((d) => ({ ...d, strokes: [...d.strokes, stroke] }));
    },
    [brushColor, brushSize, update],
  );

  // The sticker tray's handle: drag it up for more stickers and down for fewer, or tap it.
  // (It was only a tap before, so dragging it did nothing — camera-round test, 3 Dec.)
  const stickerHandleGesture = useMemo(() => {
    const slop = { top: 10, bottom: 10, left: 16, right: 16 };
    const drag = Gesture.Pan()
      .runOnJS(true)
      .hitSlop(slop)
      .activeOffsetY([-8, 8])
      .onEnd((e) => {
        if (e.translationY < -12 || e.velocityY < -300) setStickersExpanded(true);
        else if (e.translationY > 12 || e.velocityY > 300) setStickersExpanded(false);
      });
    const tap = Gesture.Tap()
      .runOnJS(true)
      .hitSlop(slop)
      .onEnd((_e, ok) => {
        if (ok) setStickersExpanded((x) => !x);
      });
    return Gesture.Exclusive(drag, tap);
  }, []);

  // --- drawing gesture (only mounted in draw mode) ---
  const drawGesture = useMemo(
    () =>
      Gesture.Pan()
        // With Reanimated installed these callbacks are workletized and run on the UI
        // thread, where calling setState directly crashes. Drawing needs React state for
        // the live path, so keep the whole gesture on the JS thread.
        .runOnJS(true)
        .maxPointers(1)
        .onBegin((e) => setLivePoints([{ x: e.x, y: e.y }]))
        .onUpdate((e) => setLivePoints((prev) => [...prev, { x: e.x, y: e.y }]))
        .onEnd(() => {
          setLivePoints((pts) => {
            commitStroke(pts);
            return [];
          });
        }),
    [commitStroke],
  );

  const onDonePress = useCallback(() => {
    if (isVideo) {
      // Nothing to flatten: the overlays ARE the output, normalised to the media.
      onDoneVideo?.(toVideoOverlays(doc.layers, cw, ch));
      return;
    }
    setSelected(null);
    setExporting(true);
    // Give React a frame to drop selection chrome before the snapshot.
    setTimeout(async () => {
      try {
        // Unique across app launches: nextId's counter restarts at 1 on every launch, so a
        // reused file name made the composer preview show the previous session's photo.
        const out = await exportEditedImage(captureRef, `${Date.now()}-${nextId('exp')}`);
        onDone(out);
      } catch {
        setExporting(false);
        Alert.alert('Export failed', 'Could not apply your edits. Try again.');
      }
    }, 60);
  }, [isVideo, onDoneVideo, doc.layers, cw, ch, onDone]);

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      {/* Top bar */}
      <View style={[styles.topBar, { paddingTop: insets.top + 6 }]}>
        <Pressable onPress={onCancel} hitSlop={10} disabled={exporting}>
          <Ionicons name="close" size={26} color="#fff" />
        </Pressable>
        <View style={styles.topRight}>
          <Pressable onPress={undo} disabled={!canUndo || exporting} hitSlop={8}>
            <Ionicons name="arrow-undo" size={22} color={canUndo ? '#fff' : '#666'} />
          </Pressable>
          <Pressable onPress={redo} disabled={!canRedo || exporting} hitSlop={8}>
            <Ionicons name="arrow-redo" size={22} color={canRedo ? '#fff' : '#666'} />
          </Pressable>
          <Pressable
            style={styles.doneBtn}
            onPress={onDonePress}
            // Photos need the decoded image to export; video has none to wait for (this
            // used to disable Done on every video, so a video couldn't leave the editor).
            disabled={exporting || (!isVideo && !image)}>
            {exporting ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.doneText}>Done</Text>
            )}
          </Pressable>
        </View>
      </View>

      {/* Canvas area */}
      <View style={styles.canvasArea}>
        {failed ? (
          <ThemedText style={{ color: '#fff', textAlign: 'center', padding: 24 }}>
            This photo can&apos;t be opened. Pick another.
          </ThemedText>
        ) : !image && !isVideo ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <View
            ref={captureRef}
            collapsable={false}
            style={{ width: cw, height: ch, overflow: 'hidden' }}>
            {isVideo ? (
              <VideoView
                player={player}
                style={{ width: cw, height: ch }}
                contentFit="cover"
                nativeControls={false}
              />
            ) : (
              <Canvas style={{ width: cw, height: ch }}>
                <Group>
                  <SkiaImage image={image} x={0} y={0} width={cw} height={ch} fit="cover">
                    {filterMatrix ? <ColorMatrix matrix={filterMatrix} /> : null}
                  </SkiaImage>
                  {doc.strokes.map((s) => (
                    <SkiaPath
                      key={s.id}
                      path={toPath(s.points)}
                      color={s.color}
                      style="stroke"
                      strokeWidth={s.width}
                      strokeCap="round"
                      strokeJoin="round"
                    />
                  ))}
                  {livePoints.length > 0 ? (
                    <SkiaPath
                      path={toPath(livePoints)}
                      color={brushColor}
                      style="stroke"
                      strokeWidth={brushSize}
                      strokeCap="round"
                      strokeJoin="round"
                    />
                  ) : null}
                </Group>
              </Canvas>
            )}

            {/* Tap empty canvas to deselect. Must sit UNDER the overlays — as a sibling
                painted after them it would swallow their pan/pinch/rotate and badges. */}
            {tool !== 'draw' && selected ? (
              <Pressable style={StyleSheet.absoluteFill} onPress={() => setSelected(null)} />
            ) : null}

            {/* Text / sticker overlays */}
            {doc.layers.map((l) => (
              <EditableOverlay
                key={l.id}
                layer={l}
                selected={!exporting && selected === l.id}
                onSelect={setSelected}
                onCommit={commitTransform}
                onDelete={deleteLayer}
                onEditText={(id) => {
                  const layer = doc.layers.find((x) => x.id === id);
                  if (layer?.kind === 'text') {
                    setTextDraft({
                      id,
                      text: layer.text,
                      color: layer.color,
                      fontFamily: layer.fontFamily,
                    });
                  }
                }}
              />
            ))}

            {/* Drawing capture layer (on top) only in draw mode */}
            {tool === 'draw' ? (
              <GestureDetector gesture={drawGesture}>
                <View style={StyleSheet.absoluteFill} />
              </GestureDetector>
            ) : null}
          </View>
        )}
      </View>

      {/* Contextual panel */}
      {!exporting ? (
        <View
          style={[
            styles.panel,
            // Typing a GIF search: lift the tray (and its results) above the keyboard.
            { paddingBottom: tool === 'sticker' && keyboard > 0 ? keyboard : insets.bottom + 6 },
          ]}>
          {tool === 'filter' ? (
            <FilterSwatches image={image} activeId={doc.filterId} onPick={setFilter} />
          ) : null}

          {tool === 'sticker' ? (
            <View>
              <GestureDetector gesture={stickerHandleGesture}>
                <View
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={stickersExpanded ? 'Show fewer stickers' : 'Show more stickers'}
                  accessibilityHint="Drag up or down, or tap"
                  accessibilityActions={[{ name: 'activate' }]}
                  onAccessibilityAction={() => setStickersExpanded((e) => !e)}
                  style={styles.stickerHandle}>
                  <Ionicons name="chevron-up" size={13} color={stickersExpanded ? '#666' : '#ddd'} />
                  <View style={styles.stickerHandleLine} />
                  <View style={styles.stickerHandleLine} />
                  <View style={styles.stickerHandleLine} />
                  <Ionicons name="chevron-down" size={13} color={stickersExpanded ? '#ddd' : '#666'} />
                </View>
              </GestureDetector>
              {/* Words / Icons / Doodles are Phixr's own; Emoji keeps the system set. */}
              <View style={styles.stickerTabs}>
                {stickerTabs.map((t) => {
                  const on = stickerTab === t.key;
                  return (
                    <Pressable
                      key={t.key}
                      onPress={() => setStickerTab(t.key)}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: on }}
                      style={[styles.stickerTab, on && styles.stickerTabOn]}
                      onPressIn={() => {
                        stickerRestored.current = null;
                      }}>
                      <Text style={[styles.stickerTabText, on && styles.stickerTabTextOn]}>{t.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {isVideo ? (
                // Kept mounted (just hidden) so the search and results survive tab switches.
                <View style={stickerTab === 'gifs' ? undefined : styles.hidden}>
                  <GifTray
                    maxHeight={stickersExpanded ? Math.round(winH * 0.5) : STICKER_TRAY_HEIGHT - 40}
                    onPick={pickGif}
                  />
                </View>
              ) : null}
              {stickerTab === 'gifs' ? null : (
              <ScrollView
                key={stickerTab}
                ref={stickerScrollRef}
                style={{ maxHeight: stickersExpanded ? Math.round(winH * 0.55) : STICKER_TRAY_HEIGHT }}
                contentContainerStyle={styles.stickerGrid}
                scrollEventThrottle={32}
                onScroll={(e) => {
                  stickerOffsets.current[stickerTab] = e.nativeEvent.contentOffset.y;
                }}
                // Back where you left off on this tab (once per opening of the tray/tab).
                onContentSizeChange={() => {
                  if (stickerRestored.current === stickerTab) return;
                  stickerRestored.current = stickerTab;
                  const y = stickerOffsets.current[stickerTab] ?? 0;
                  if (y > 0) stickerScrollRef.current?.scrollTo({ y, animated: false });
                }}>
                {stickerTab === 'emoji'
                  ? STICKERS.map((e) => (
                      <Pressable key={e} style={styles.stickerCell} onPress={() => pickSticker(e)}>
                        <Text style={{ fontSize: 32 }}>{e}</Text>
                      </Pressable>
                    ))
                  : PHIXR_STICKERS.filter((st) => st.set === stickerTab).map((st) => (
                      <Pressable
                        key={st.id}
                        style={styles.stickerCell}
                        accessibilityLabel={`${st.label} sticker`}
                        onPress={() => pickSticker(st.id)}>
                        <StickerGlyph glyph={st.id} size={stickerTab === 'words' ? 30 : 34} />
                      </Pressable>
                    ))}
              </ScrollView>
              )}
            </View>
          ) : null}

          {tool === 'draw' ? (
            <View style={styles.rowPad}>
              <View style={styles.drawRow}>
                {BRUSH_SIZES.map((s) => (
                  <Pressable
                    key={s}
                    onPress={() => setBrushSize(s)}
                    style={[styles.brushDotWrap, brushSize === s && styles.brushDotSel]}>
                    <View
                      style={{ width: s, height: s, borderRadius: s / 2, backgroundColor: '#fff' }}
                    />
                  </Pressable>
                ))}
                <View style={{ width: 12 }} />
                {PALETTE.map((c) => (
                  <Pressable
                    key={c}
                    onPress={() => setBrushColor(c)}
                    style={[
                      styles.swatch,
                      { backgroundColor: c },
                      brushColor === c && styles.swatchSel,
                    ]}
                  />
                ))}
              </View>
            </View>
          ) : null}

          {tool === 'text' ? (
            <View style={styles.rowPad}>
              <Pressable
                style={styles.addTextBtn}
                onPress={() =>
                  setTextDraft({
                    id: null,
                    text: '',
                    color: PALETTE[0],
                    fontFamily: FONTS[0].family,
                  })
                }>
                <Ionicons name="add" size={18} color="#fff" />
                <Text style={styles.addTextLabel}>Add text</Text>
              </Pressable>
            </View>
          ) : null}

          {/* Tool tabs */}
          <View style={styles.tabs}>
            {/* Filters and Draw are burn-in effects, which video can't do without a
                re-encode — so video gets Text and Sticker only. */}
            {!isVideo ? (
              <ToolTab
                icon="color-filter-outline"
                label="Filters"
                active={tool === 'filter'}
                onPress={() => setTool('filter')}
              />
            ) : null}
            <ToolTab
              icon="text-outline"
              label="Text"
              active={tool === 'text'}
              onPress={() => setTool('text')}
            />
            <ToolTab
              icon="happy-outline"
              label="Sticker"
              active={tool === 'sticker'}
              onPress={() => {
                stickerRestored.current = null; // reopened tray → back to where you were
                setTool('sticker');
              }}
            />
            {!isVideo ? (
              <ToolTab
                icon="brush-outline"
                label="Draw"
                active={tool === 'draw'}
                onPress={() => setTool('draw')}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Text input modal */}
      {textDraft ? (
        // KeyboardAvoidingView, because the font + colour row lives at the bottom and the
        // keyboard is up the whole time you're typing — the controls were simply
        // unreachable, so text could never be recoloured.
        <KeyboardAvoidingView
          style={styles.textModal}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={[styles.textModalBar, { paddingTop: insets.top + 8 }]}>
            <Pressable onPress={() => setTextDraft(null)} hitSlop={10}>
              <ThemedText style={{ color: '#fff' }}>Cancel</ThemedText>
            </Pressable>
            <Pressable onPress={saveText} hitSlop={10}>
              <Text style={styles.doneText}>Done</Text>
            </Pressable>
          </View>
          <TextInput
            value={textDraft.text}
            onChangeText={(t) => setTextDraft((d) => (d ? { ...d, text: t } : d))}
            placeholder="Type something"
            placeholderTextColor="rgba(255,255,255,0.5)"
            autoFocus
            multiline
            style={[
              styles.textModalInput,
              {
                color: textDraft.color,
                fontFamily: textDraft.fontFamily === 'System' ? undefined : textDraft.fontFamily,
              },
            ]}
          />
          <View style={styles.textModalControls}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.rowPad}>
              {FONTS.map((f) => (
                <Pressable
                  key={f.family}
                  onPress={() => setTextDraft((d) => (d ? { ...d, fontFamily: f.family } : d))}
                  style={[
                    styles.fontChip,
                    textDraft.fontFamily === f.family && styles.fontChipSel,
                  ]}>
                  <Text
                    style={{
                      color: '#fff',
                      fontFamily: f.family === 'System' ? undefined : f.family,
                    }}>
                    {f.label}
                  </Text>
                </Pressable>
              ))}
              <View style={{ width: 12 }} />
              {PALETTE.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => setTextDraft((d) => (d ? { ...d, color: c } : d))}
                  style={[
                    styles.swatch,
                    { backgroundColor: c },
                    textDraft.color === c && styles.swatchSel,
                  ]}
                />
              ))}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      ) : null}

      {/* No ReportFab here any more: the editor is a pushed card rather than a modal
          route, so the app-wide one reaches it — and two of them would fight. */}
    </View>
  );
}

function ToolTab({
  icon,
  label,
  active,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable style={styles.tab} onPress={onPress}>
      <Ionicons name={icon} size={22} color={active ? BRAND.accent : '#fff'} />
      <Text style={[styles.tabLabel, active && { color: BRAND.accent }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  // Above the canvas: an expanded sticker tray shrinks the canvas, and the photo
  // (centred, drawn at its own size) would otherwise spill up over these buttons.
  topBar: {
    zIndex: 2,
    backgroundColor: '#000',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  doneBtn: {
    backgroundColor: BRAND.accent,
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 18,
    minWidth: 60,
    alignItems: 'center',
  },
  doneText: { color: '#fff', fontWeight: '700' },
  canvasArea: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  panel: { backgroundColor: '#111' },
  rowPad: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  filterChip: { alignItems: 'center', gap: 4, marginRight: 6 },
  filterSwatch: {
    width: SWATCH + 4,
    height: SWATCH + 4,
    borderRadius: 8,
    borderWidth: 2,
    backgroundColor: '#222',
    overflow: 'hidden',
  },
  filterSwatchCanvas: { width: SWATCH, height: SWATCH },
  chipLabel: { color: '#aaa', fontSize: 11 },
  chipActive: { color: BRAND.accent, fontWeight: '600' },
  stickerTabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 10 },
  stickerTab: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#555',
  },
  stickerTabOn: { backgroundColor: BRAND.accent, borderColor: BRAND.accent },
  stickerTabText: { color: '#bbb', fontSize: 13, fontWeight: '600' },
  stickerTabTextOn: { color: '#fff' },
  hidden: { display: 'none' },
  stickerHandle: { alignSelf: 'center', alignItems: 'center', paddingTop: 6, paddingBottom: 4, paddingHorizontal: 32, gap: 2 },
  stickerHandleLine: { width: 22, height: 2, borderRadius: 1, backgroundColor: '#bbb' },
  stickerGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 6, paddingVertical: 6 },
  stickerCell: { width: '25%', height: 80, alignItems: 'center', justifyContent: 'center' },
  drawRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  brushDotWrap: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#333',
  },
  brushDotSel: { borderColor: BRAND.accent },
  swatch: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: 'transparent' },
  swatchSel: { borderColor: '#fff' },
  addTextBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#222',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
  },
  addTextLabel: { color: '#fff', fontWeight: '600' },
  tabs: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#222',
  },
  tab: { alignItems: 'center', gap: 3 },
  tabLabel: { color: '#fff', fontSize: 11 },
  textModal: {
    // Above topBar: its Done would leave the editor and drop the words.
    zIndex: 3,
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.9)',
  },
  textModalBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  textModalInput: {
    flex: 1,
    fontSize: 30,
    fontWeight: '700',
    textAlign: 'center',
    paddingHorizontal: 24,
  },
  textModalControls: { paddingBottom: 30 },
  fontChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#333',
  },
  fontChipSel: { borderColor: BRAND.accent },
});
