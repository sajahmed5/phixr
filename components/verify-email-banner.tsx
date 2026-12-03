import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { useConfirmEmail } from '@/lib/confirm-email';

/** On your own profile until the email is confirmed: what it unlocks, and the way to do it. */
export function VerifyEmailBanner({ topInset = 0 }: { topInset?: number }) {
  const theme = useTheme();
  const { user } = useAuth();
  const { needed, open, resend, resendIn } = useConfirmEmail();
  const [note, setNote] = useState<string | null>(null);
  if (!needed) return null;

  const again = async () => {
    setNote(null);
    try {
      await resend();
      setNote('Sent. Check your inbox and spam.');
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Couldn’t send it. Try again in a bit.');
    }
  };

  return (
    <View
      style={[
        styles.card,
        { borderColor: BRAND.accent, backgroundColor: theme.background, marginTop: topInset + 8 },
      ]}>
      <View style={styles.title}>
        <Ionicons name="mail-unread-outline" size={18} color={BRAND.accent} />
        <ThemedText type="smallBold">Confirm your email</ThemedText>
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {note ?? `Then you can post, message and add a photo. We sent a link to ${user?.email}. If it’s not in your inbox, check Junk or Spam.`}
      </ThemedText>
      <View style={styles.actions}>
        <Pressable onPress={again} disabled={resendIn > 0} hitSlop={8} accessibilityRole="button">
          <ThemedText type="smallBold" style={{ color: resendIn > 0 ? theme.textSecondary : BRAND.accent }}>
            {resendIn > 0 ? `Send again in ${resendIn}s` : 'Send again'}
          </ThemedText>
        </Pressable>
        <Pressable onPress={() => open(true)} hitSlop={8} accessibilityRole="button">
          <ThemedText type="smallBold" style={{ color: BRAND.accent }}>
            Change email
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 6, padding: 12, marginHorizontal: 16, marginBottom: 8, borderRadius: 14, borderWidth: 1.5 },
  title: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  actions: { flexDirection: 'row', gap: 20, marginTop: 2 },
});
