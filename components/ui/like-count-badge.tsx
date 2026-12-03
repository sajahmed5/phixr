import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, Text, View } from 'react-native';

import { formatCount } from '@/lib/format';

/**
 * How many likes a post has, bottom-right on a grid tile (Saj, 3 December). Nothing when
 * there are none yet, or the count is hidden (by its owner, or by your own setting).
 */
export function LikeCountBadge({ count, hidden }: { count: number | null | undefined; hidden: boolean }) {
  if (hidden || !count || count <= 0) return null;
  return (
    <View
      style={styles.badge}
      accessible
      accessibilityLabel={count === 1 ? '1 like' : `${count} likes`}>
      <Ionicons name="heart" size={10} color="#fff" />
      <Text style={styles.text}>{formatCount(count)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  text: { color: '#fff', fontSize: 11, fontWeight: '700' },
});
