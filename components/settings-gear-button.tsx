import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet } from 'react-native';

import { useTheme } from '@/hooks/use-theme';

/** Header gear that opens Settings — top-right on the own-profile tab. */
/** `color`: icon colour — the profile cover (#106) draws it white. */
export function SettingsGearButton({ color }: { color?: string } = {}) {
  const router = useRouter();
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Settings"
      hitSlop={8}
      onPress={() => router.push('/settings')}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
      <Ionicons name="settings-outline" size={22} color={color ?? theme.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { paddingHorizontal: 16 },
  pressed: { opacity: 0.5 },
});
