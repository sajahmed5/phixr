import { Stack } from 'expo-router';
import { Image, Platform, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';

/**
 * Shown on the web (joinphixr.com) for every app page while the web app is closed before
 * launch (lib/web-access.ts). Sends people to the waitlist on the landing page.
 */
export default function ComingSoonScreen() {
  const goToWaitlist = () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.href = '/#join';
  };

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: false, title: 'Phixr is coming soon' }} />
      <View style={styles.content}>
        <Image source={require('@/assets/images/icon.png')} style={styles.icon} />
        <ThemedText type="subtitle" style={styles.center}>
          Phixr is coming soon
        </ThemedText>
        <ThemedText style={styles.center}>
          We’re testing it on iPhone and Android right now. Join the waitlist and we’ll email you
          the day it’s out.
        </ThemedText>
        <Button title="Join the waitlist" onPress={goToWaitlist} />
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: {
    flex: 1,
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    justifyContent: 'center',
    alignItems: 'stretch',
    padding: 24,
    gap: 16,
  },
  icon: { width: 72, height: 72, borderRadius: 18, alignSelf: 'center' },
  center: { textAlign: 'center' },
});
