import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, Text, View } from 'react-native';

import { formatCount } from '@/lib/format';

/**
 * On your own profile grid: how each post is doing — likes, comments and skips — along
 * the bottom of the tile (report 141, Saj 3 December). Totals only, never who skipped.
 * Zeros show too, so a quiet post reads as quiet rather than as missing numbers.
 */
export function PostStatsBadge({
  likes,
  comments,
  skips,
}: {
  likes: number | null | undefined;
  comments: number | null | undefined;
  skips: number | null | undefined;
}) {
  const l = Math.max(0, likes ?? 0);
  const c = Math.max(0, comments ?? 0);
  const s = Math.max(0, skips ?? 0);
  const label = `${l === 1 ? '1 like' : `${l} likes`}, ${c === 1 ? '1 comment' : `${c} comments`}, ${
    s === 1 ? '1 skip' : `${s} skips`
  }`;
  return (
    <View style={styles.badge} accessible accessibilityLabel={label}>
      <Ionicons name="heart" size={10} color="#fff" />
      <Text style={styles.text}>{formatCount(l)}</Text>
      <Ionicons name="chatbubble" size={9} color="#fff" style={styles.gap} />
      <Text style={styles.text}>{formatCount(c)}</Text>
      <Ionicons name="close" size={11} color="#fff" style={styles.gap} />
      <Text style={styles.text}>{formatCount(s)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: 'absolute',
    left: 4,
    bottom: 4,
    maxWidth: '94%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  gap: { marginLeft: 4 },
  text: { color: '#fff', fontSize: 10, fontWeight: '700' },
});
