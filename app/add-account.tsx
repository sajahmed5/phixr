import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { listAccounts } from '@/lib/accounts';
import { useAuth } from '@/lib/auth-context';
import { getClientSettings, settingNumber } from '@/lib/settings';
import { useCooldown } from '@/lib/use-cooldown';
import { validateLoginId } from '@/lib/login-id';

const RESET_COOLDOWN_SECONDS = 60;

/**
 * Part 11: add another account to this device. Signing in here does NOT
 * sign anything out — the current account's session stays in the device
 * vault and shows in the switcher. "Create a new account" releases the
 * active session (the vault keeps it) and runs the normal signup flow.
 */
export default function AddAccountScreen() {
  const router = useRouter();
  const { reload, releaseForNewAccount, sendPasswordReset, signIn } = useAuth();
  const cooldown = useCooldown();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const guardLimit = async (): Promise<boolean> => {
    const [accounts, settings] = await Promise.all([listAccounts(), getClientSettings()]);
    const max = settingNumber(settings, 'max_linked_accounts', 5);
    if (accounts.length >= max) {
      setError(`You can be signed in to up to ${max} accounts on one device.`);
      return false;
    }
    return true;
  };

  const signInExisting = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setResetSent(false);
    try {
      if (!(await guardLimit())) return;
      // The vault holds the current account already; signing in swaps the
      // ACTIVE session only. If it fails, the previous session is untouched.
      // (Signing in to an account that's already linked just becomes a switch.)
      // `email` may be a username: see lib/handle-login.ts.
      const { error: err } = await signIn(email, password);
      if (err) {
        setError(
          err.status === 429 || /connect/i.test(err.message)
            ? err.message
            : 'Wrong email, username or password.',
        );
        return;
      }
      reload();
      router.dismissTo('/');
    } finally {
      setBusy(false);
    }
  };

  // The sign-in screen's "Forgot password" page is off limits while signed in (the auth
  // guard sends you home), so the reset email is sent from here. The emailed link opens
  // /reset-password, which signs this device in to that account; the current account
  // stays in the device vault.
  const forgotPassword = async () => {
    if (busy || cooldown.active) return;
    setError(null);
    setResetSent(false);
    if (validateLoginId(email)) {
      setError('Enter the account’s email or username above, then tap Forgot password.');
      return;
    }
    setBusy(true);
    try {
      if (!(await guardLimit())) return;
      const { error: err } = await sendPasswordReset(email, Linking.createURL('/reset-password'));
      cooldown.start(RESET_COOLDOWN_SECONDS);
      if (err) setError(err.message);
      // Non-enumerating: don't reveal whether the address has an account.
      else setResetSent(true);
    } finally {
      setBusy(false);
    }
  };

  const createNew = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await guardLimit())) return;
      // Release ONLY the live session — the vault still holds every account,
      // so they all reappear in the switcher after signup completes.
      await releaseForNewAccount();
      router.replace('/(auth)/signup/account');
    } catch {
      setError('Couldn’t start a new account. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ThemedView style={styles.fill}>
      <View style={styles.body}>
        <ThemedText type="small" themeColor="textSecondary">
          Sign in to another Phixr account. Your current accounts stay signed in on this
          device — switch between them from your profile.
        </ThemedText>
        <TextField
          label="Email or username"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="username"
          placeholder="you@example.com or @username"
          value={email}
          onChangeText={setEmail}
        />
        <TextField
          label="Password"
          secureTextEntry
          value={password}
          onChangeText={setPassword}
        />
        <Pressable
          onPress={() => void forgotPassword()}
          disabled={busy || cooldown.active}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy || cooldown.active }}
          style={styles.forgot}>
          <ThemedText type="linkPrimary">
            {cooldown.active ? `Send again in ${cooldown.remaining}s` : 'Forgot password?'}
          </ThemedText>
        </Pressable>
        {error ? <FormMessage tone="error">{error}</FormMessage> : null}
        {resetSent ? (
          <FormMessage tone="success">
            If that account exists, a reset link is on its way to its email. Open it on this
            phone to choose a new password. If it’s not in your inbox, check Junk or Spam.
          </FormMessage>
        ) : null}
        <Button
          title={busy ? 'Signing in…' : 'Sign in'}
          onPress={signInExisting}
          disabled={busy || !email.trim() || !password}
        />
        <Button title="Create a new account instead" variant="secondary" onPress={createNew} disabled={busy} />
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: 20, gap: 14 },
  forgot: { alignSelf: 'flex-end' },
});
