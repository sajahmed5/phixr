import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, View } from 'react-native';

import { BRAND } from '@/constants/config';

/** A small orange heart on a grid tile: you've already liked this post. */
export function LikedBadge() {
  return (
    <View style={styles.badge} accessible accessibilityLabel="You liked this">
      <Ionicons name="heart" size={12} color={BRAND.accent} />
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: 7,
    left: 7,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
