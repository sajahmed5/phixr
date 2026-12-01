import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { notify } from '@/lib/confirm';
import { useConfirmEmail } from '@/lib/confirm-email';
import { mediaSource } from '@/lib/media';
import type { GridPost } from '@/lib/profile';
import {
  COVER_COLORS,
  downloadPostImage,
  removeCover,
  setCoverColor,
  setCoverPhoto,
  setCoverPosition,
} from '@/lib/profile-cover';
import { ProfilePhotoError } from '@/lib/profile-photo';

type Current = { url: string | null; color: string | null; position: number };
type Step =
  | { kind: 'menu' }
  | { kind: 'posts' }
  | { kind: 'frame'; uri: string; local: boolean; position: number };

/** How far (pt) a drag must travel to pan the photo from top to bottom. */
const DRAG_RANGE = 220;

/**
 * Change cover (report #106, mock C): a photo from your phone, one of your public
 * photos, or a plain colour; or remove it. Photos are framed by dragging them up
 * or down inside the cover's shape before saving.
 */
export function CoverSheet({
  visible,
  current,
  posts,
  onClose,
  onChanged,
}: {
  visible: boolean;
  current: Current;
  /** Your own posts — only public photos are offered (a cover is public). */
  posts: GridPost[] | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { ask } = useConfirmEmail();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [step, setStep] = useState<Step>({ kind: 'menu' });
  const [busy, setBusy] = useState(false);
  const dragStart = useRef(50);

  const usable = (posts ?? []).filter(
    (p) => p.visibility === 'public' && p.media_type === 'image' && p.moderation_status === 'approved',
  );

  const close = () => {
    if (busy) return;
    setStep({ kind: 'menu' });
    onClose();
  };

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onChanged();
      setStep({ kind: 'menu' });
      onClose();
    } catch (e) {
      notify(
        'Couldn’t update your cover',
        e instanceof ProfilePhotoError ? e.message : 'Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  const fromPhone = async () => {
    if (ask('over')) return;
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
    if (res.canceled || !res.assets?.length) return;
    setStep({ kind: 'frame', uri: res.assets[0].uri, local: true, position: 50 });
  };

  const fromPost = async (post: GridPost) => {
    setBusy(true);
    try {
      const uri = await downloadPostImage(post.id);
      setStep({ kind: 'frame', uri, local: true, position: 50 });
    } catch {
      notify('Couldn’t open that photo', 'Try another one.');
    } finally {
      setBusy(false);
    }
  };

  const frameW = width - 32;
  // Roughly the cover's own shape on the profile (it grows with a longer bio).
  const frameH = Math.round(frameW * 0.75);
  const framePos = step.kind === 'frame' ? step.position : 50;

  // Dragging down shows more of the top of the photo (position goes towards 0).
  // eslint-disable-next-line react-hooks/refs -- the ref is only read inside gesture handlers
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      dragStart.current = framePos;
    },
    onPanResponderMove: (_e, g) => {
      const next = Math.min(100, Math.max(0, dragStart.current - (g.dy / DRAG_RANGE) * 100));
      setStep((s) => (s.kind === 'frame' ? { ...s, position: next } : s));
    },
  });

  const tile = Math.floor((width - 32 - 8) / 3);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Close" />
      <View
        style={[
          styles.sheet,
          { backgroundColor: theme.background, paddingBottom: insets.bottom + 16 },
          step.kind === 'posts' && { maxHeight: '80%' },
        ]}>
        <View style={[styles.grip, { backgroundColor: theme.textSecondary }]} />

        {step.kind === 'menu' ? (
          <>
            <ThemedText type="subtitle" style={styles.title}>
              Change cover
            </ThemedText>
            <Row icon="images-outline" label="Choose from your phone" onPress={() => void fromPhone()} disabled={busy} />
            {usable.length > 0 ? (
              <Row icon="grid-outline" label="Use one of your posts" onPress={() => setStep({ kind: 'posts' })} disabled={busy} />
            ) : null}
            {current.url ? (
              <Row
                icon="move-outline"
                label="Move the photo"
                onPress={() => setStep({ kind: 'frame', uri: current.url!, local: false, position: current.position })}
                disabled={busy}
              />
            ) : null}
            <ThemedText type="small" themeColor="textSecondary" style={styles.section}>
              Or a colour
            </ThemedText>
            <View style={styles.swatches}>
              {COVER_COLORS.map((c) => {
                const on = !current.url && (current.color ?? COVER_COLORS[0]).toLowerCase() === c.toLowerCase();
                return (
                  <Pressable
                    key={c}
                    disabled={busy}
                    onPress={() => void run(() => setCoverColor(c, current.url))}
                    accessibilityRole="button"
                    accessibilityLabel={`Colour ${c}`}
                    accessibilityState={{ selected: on }}
                    style={[styles.swatch, { backgroundColor: c }, on && { borderColor: theme.text, borderWidth: 2.5 }]}
                  />
                );
              })}
            </View>
            {current.url || current.color ? (
              <Row
                icon="trash-outline"
                label="Remove cover"
                danger
                onPress={() => void run(() => removeCover(current.url))}
                disabled={busy}
              />
            ) : null}
            <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
              Everyone who can open your profile sees your cover, even if your account is private.
            </ThemedText>
            {busy ? <ActivityIndicator color={theme.textSecondary} /> : null}
          </>
        ) : null}

        {step.kind === 'posts' ? (
          <>
            <View style={styles.headRow}>
              <Pressable onPress={() => setStep({ kind: 'menu' })} hitSlop={10} accessibilityLabel="Back">
                <Ionicons name="chevron-back" size={22} color={theme.text} />
              </Pressable>
              <ThemedText type="subtitle">Pick a photo</ThemedText>
              <View style={{ width: 22 }} />
            </View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
              Only your public photos can be a cover.
            </ThemedText>
            {busy ? <ActivityIndicator style={{ padding: 12 }} color={theme.textSecondary} /> : null}
            <FlatList
              data={usable}
              numColumns={3}
              keyExtractor={(p) => p.id}
              columnWrapperStyle={{ gap: 4 }}
              contentContainerStyle={{ gap: 4 }}
              renderItem={({ item }) => (
                <Pressable
                  disabled={busy}
                  onPress={() => void fromPost(item)}
                  accessibilityRole="button"
                  accessibilityLabel="Use this photo"
                  style={{ width: tile, height: tile, borderRadius: 6, overflow: 'hidden' }}>
                  <Image source={mediaSource(item.thumbnail_url)} style={StyleSheet.absoluteFill} contentFit="cover" />
                </Pressable>
              )}
            />
          </>
        ) : null}

        {step.kind === 'frame' ? (
          <>
            <ThemedText type="subtitle" style={styles.title}>
              Drag to frame it
            </ThemedText>
            <View
              {...pan.panHandlers}
              style={[styles.frame, { width: frameW, height: frameH, backgroundColor: theme.backgroundElement }]}>
              <Image
                source={{ uri: step.uri }}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                contentPosition={{ top: `${Math.round(step.position)}%`, left: '50%' }}
              />
              <View style={styles.frameHint} pointerEvents="none">
                <Ionicons name="swap-vertical" size={16} color="#fff" />
              </View>
            </View>
            <View style={styles.frameButtons}>
              <View style={{ flex: 1 }}>
                <Button
                  title="Back"
                  variant="secondary"
                  disabled={busy}
                  onPress={() => setStep({ kind: 'menu' })}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button
                  title="Save"
                  loading={busy}
                  onPress={() =>
                    void run(() =>
                      step.local
                        ? setCoverPhoto(step.uri, step.position, current.url)
                        : setCoverPosition(step.position),
                    )
                  }
                />
              </View>
            </View>
          </>
        ) : null}
      </View>
    </Modal>
  );
}

function Row({
  icon,
  label,
  onPress,
  danger,
  disabled,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const color = danger ? '#D93025' : BRAND.accent;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}>
      <Ionicons name={icon} size={22} color={color} />
      <ThemedText type="default" style={danger ? { color } : { color: theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 16,
    paddingTop: 8,
    gap: 6,
  },
  grip: { alignSelf: 'center', width: 38, height: 5, borderRadius: 3, opacity: 0.4, marginBottom: 6 },
  title: { textAlign: 'center', marginBottom: 6 },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  section: { marginTop: 6 },
  swatches: { flexDirection: 'row', gap: 10, paddingVertical: 6 },
  swatch: { width: 40, height: 40, borderRadius: 10, borderWidth: 0, borderColor: 'transparent' },
  note: { marginVertical: 4 },
  frame: { alignSelf: 'center', borderRadius: 14, overflow: 'hidden' },
  frameHint: {
    position: 'absolute',
    right: 10,
    top: 10,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: 999,
    padding: 6,
  },
  frameButtons: { flexDirection: 'row', gap: 10, marginTop: 10 },
});
