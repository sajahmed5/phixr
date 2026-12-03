import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useInboxBadge } from '@/lib/inbox-badge';

/**
 * Messages, top right on Home, Following, Discover and Profile (Saj, 3 December: Search
 * took Messages' place in the tab bar, and messages must stay easy to reach). The orange
 * number is the same unread count the tab used to show.
 */
export function MessagesButton({
  color,
  size = 24,
  shadow,
  style,
}: {
  /** Icon colour: white over a photo (Home, the profile cover). */
  color?: string;
  size?: number;
  /** A text shadow for the icon, so it reads over a photo. */
  shadow?: StyleProp<TextStyle>;
  style?: StyleProp<ViewStyle>;
}) {
  const router = useRouter();
  const theme = useTheme();
  const count = useInboxBadge();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={count > 0 ? `Messages, ${count} new` : 'Messages'}
      hitSlop={10}
      onPress={() => router.push('/messages')}
      style={({ pressed }) => [styles.button, style, pressed && styles.pressed]}>
      <Ionicons name="chatbubble-outline" size={size} color={color ?? theme.text} style={shadow} />
      {count > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{count > 9 ? '9+' : count}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { paddingHorizontal: 4 },
  pressed: { opacity: 0.5 },
  badge: {
    position: 'absolute',
    top: -5,
    right: -6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: BRAND.onAccent, fontSize: 11, fontWeight: '700' },
});
