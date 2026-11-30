import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { getMyApplication, STATUS_TITLE, type BusinessApplication } from '@/lib/business-application';

/** Opens the business application, showing where it is. Reloads when you come back to it. */
export function ApplicationCard() {
  const theme = useTheme();
  const router = useRouter();
  // undefined = not loaded (or couldn't be): the card still opens, without a status.
  const [app, setApp] = useState<BusinessApplication | null | undefined>(undefined);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      getMyApplication()
        .then((a) => alive && setApp(a))
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, []),
  );

  const todo = app === null || (!!app && app.status !== 'submitted' && app.status !== 'approved');
  const title =
    app?.status === 'approved'
      ? 'Your business is approved'
      : app && app.status !== 'draft'
        ? 'Your business application'
        : 'Get your business approved';
  const hint =
    app === undefined
      ? 'See where your application is'
      : app === null || app.status === 'draft'
        ? 'Tell us about your business to get your orange tick'
        : app.status === 'approved'
          ? 'See your details'
          : STATUS_TITLE[app.status];

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push('/business/apply')}
      style={({ pressed }) => [
        styles.card,
        { borderColor: todo ? BRAND.accent : theme.border, backgroundColor: theme.backgroundElement },
        pressed && styles.pressed,
      ]}>
      <Ionicons
        name={app?.status === 'approved' ? 'checkmark-circle' : 'shield-checkmark-outline'}
        size={24}
        color={BRAND.accent}
      />
      <View style={styles.text}>
        <ThemedText type="smallBold">{title}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {hint}
        </ThemedText>
      </View>
      <Ionicons name="chevron-forward" size={18} color={theme.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1.5, borderRadius: 14, padding: 14 },
  pressed: { opacity: 0.7 },
  text: { flex: 1, gap: 1 },
});
