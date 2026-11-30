import { StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/app-text';

/** The LIKE / SKIP / SHARE stamp that fades in with drag distance. */
export function SwipeStamp({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.stamp, { borderColor: color }]}>
      <AppText style={[styles.text, { color }]}>{label}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  stamp: {
    borderWidth: 4,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  text: {
    fontSize: 30,
    fontWeight: '900',
    letterSpacing: 2,
  },
});
