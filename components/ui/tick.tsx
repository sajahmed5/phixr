import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { BRAND } from '@/constants/config';
import { notify } from '@/lib/confirm';
import { TICK_EXPLAINED, useTick } from '@/lib/ticks';

type TickProps = {
  handle: string | null | undefined;
  size?: number;
  /** Over a photo or colour: sits on a white disc so the orange always shows. */
  disc?: boolean;
  /** Tapping says what it means. Off in lists, where a tap opens the row. */
  explain?: boolean;
};

/** The orange tick of an approved company or verified person. Nothing for anyone else. */
export function Tick({ handle, size = 14, disc = false, explain = false }: TickProps) {
  const kind = useTick(handle);
  if (!kind) return null;
  const { title, body } = TICK_EXPLAINED[kind];
  const outer = disc ? size + 4 : size;
  const mark = (
    <View
      style={[
        styles.mark,
        { width: outer, height: outer, borderRadius: outer / 2 },
        disc && styles.disc,
      ]}>
      {/* The check is a hole in the icon: white behind it on any background. */}
      <View style={[styles.hole, { width: size * 0.6, height: size * 0.6, borderRadius: size * 0.3 }]} />
      <Ionicons name="checkmark-circle" size={size} color={BRAND.accent} />
    </View>
  );
  if (!explain) {
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={title}>
        {mark}
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => notify(title, body)}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint="Says what the tick means">
      {mark}
    </Pressable>
  );
}

/** A name with its tick after it. The name shortens; the tick always shows. */
export function NameWithTick({
  children,
  style,
  ...tick
}: TickProps & { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.row, style]}>
      <View style={styles.name}>{children}</View>
      <Tick {...tick} />
    </View>
  );
}

/** For a tick inside a sentence. */
export function InlineTick({ handle, size = 13 }: { handle: string | null | undefined; size?: number }) {
  const kind = useTick(handle);
  if (!kind) return null;
  return (
    <>
      {' '}
      <Ionicons
        name="checkmark-circle"
        size={size}
        color={BRAND.accent}
        accessibilityLabel={TICK_EXPLAINED[kind].title}
      />
    </>
  );
}

const styles = StyleSheet.create({
  mark: { alignItems: 'center', justifyContent: 'center' },
  disc: { backgroundColor: '#fff' },
  hole: { position: 'absolute', backgroundColor: '#fff' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  name: { flexShrink: 1, minWidth: 0 },
});
