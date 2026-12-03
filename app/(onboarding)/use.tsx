import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useIsBusiness } from '@/lib/account-type';
import { listAccounts } from '@/lib/accounts';
import { useAuth } from '@/lib/auth-context';
import { confirm } from '@/lib/confirm';
import { setAccountType } from '@/lib/business';

type Use = 'personal' | 'business';

const OPTIONS: { key: Use; icon: keyof typeof Ionicons.glyphMap; title: string; hint: string }[] = [
  {
    key: 'personal',
    icon: 'person-outline',
    title: 'Personal',
    hint: 'For friends and scrolling: post, swipe, follow and message.',
  },
  {
    key: 'business',
    icon: 'briefcase-outline',
    title: 'Business',
    hint: 'For businesses and creators: analytics, scheduling, boosts and earnings.',
  },
];

/**
 * First step of onboarding for adults: Personal or Business. Under-18s skip it (the
 * server refuses them a business account). Either can be changed later in Settings.
 */
export default function OnboardingUseScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { reload, user, signOut, switchAccount } = useAuth();
  const isBusiness = useIsBusiness();
  const [choice, setChoice] = useState<Use>(isBusiness ? 'business' : 'personal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if ((choice === 'business') !== isBusiness) {
        await setAccountType(choice);
        reload();
      }
      router.push(choice === 'business' ? '/(onboarding)/business' : '/(onboarding)/tags');
    } catch (e) {
      setError(
        e && typeof e === 'object' && 'message' in e && String(e.message).includes('18+')
          ? 'Business accounts are for over-18s. Choose Personal to carry on.'
          : 'Could not save that. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  // There's no step before this one (the account already exists), so back means "finish
  // later": go back to another account on this phone, or sign out (report 124).
  const finishLater = async () => {
    if (busy) return;
    const other = (await listAccounts()).find((a) => a.user_id !== user?.id);
    if (other) {
      const go = await confirm(
        'Finish setting up later?',
        `Go back to @${other.handle}. This account carries on from here next time you switch to it.`,
        `Go to @${other.handle}`,
        false,
      );
      if (go) await switchAccount(other.user_id);
      return;
    }
    const leave = await confirm(
      'Finish setting up later?',
      'You’ll be signed out. Sign in again to carry on from here.',
      'Sign out',
    );
    if (leave) await signOut();
  };

  return (
    <AuthScreen
      brand
      onBack={() => void finishLater()}
      title="How will you use Phixr?"
      subtitle="You can change this later in Settings."
      footer={
        <>
          {error ? <FormMessage tone="error">{error}</FormMessage> : null}
          <Button title="Continue" onPress={next} loading={busy} />
        </>
      }>
      {OPTIONS.map((o) => {
        const on = choice === o.key;
        return (
          <Pressable
            key={o.key}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => {
              setError(null);
              setChoice(o.key);
            }}
            style={[styles.option, { borderColor: on ? BRAND.accent : theme.border }]}>
            <Ionicons name={o.icon} size={26} color={on ? BRAND.accent : theme.textSecondary} />
            <View style={styles.text}>
              <ThemedText type="default" style={styles.bold}>
                {o.title}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {o.hint}
              </ThemedText>
            </View>
            <Ionicons
              name={on ? 'radio-button-on' : 'radio-button-off'}
              size={22}
              color={on ? BRAND.accent : theme.textSecondary}
            />
          </Pressable>
        );
      })}
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  option: { flexDirection: 'row', alignItems: 'center', gap: 14, borderWidth: 1.5, borderRadius: 16, padding: 16 },
  text: { flex: 1, gap: 2 },
  bold: { fontWeight: '700' },
});
