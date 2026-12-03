import { useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import { useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useAuth } from '@/lib/auth-context';
import { useCooldown } from '@/lib/use-cooldown';
import { validateLoginId } from '@/lib/login-id';

const RESET_COOLDOWN_SECONDS = 60;

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const { sendPasswordReset } = useAuth();
  const cooldown = useCooldown();

  const [email, setEmail] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const emailError = touched ? validateLoginId(email) : null;

  async function onSubmit() {
    setTouched(true);
    setError(null);
    if (validateLoginId(email) || cooldown.active) return;

    setSubmitting(true);
    // redirectTo makes the emailed link reopen the app on /reset-password, where the
    // person chooses a new password (app/reset-password.tsx).
    const redirectTo = Linking.createURL('/reset-password');
    const { error: resetError } = await sendPasswordReset(email, redirectTo);
    setSubmitting(false);
    cooldown.start(RESET_COOLDOWN_SECONDS);

    if (resetError) {
      setError(resetError.message);
      return;
    }
    // Non-enumerating: don't reveal whether the address has an account.
    setSent(true);
  }

  return (
    <AuthScreen
      title="Reset password"
      subtitle="Enter your email or username. We'll email you a link to set a new password."
      onBack={() => router.back()}
      footer={
        <Button
          title={cooldown.active ? `Resend in ${cooldown.remaining}s` : 'Send reset link'}
          onPress={onSubmit}
          loading={submitting}
          disabled={cooldown.active}
        />
      }>
      {error ? <FormMessage tone="error">{error}</FormMessage> : null}
      {sent ? (
        <FormMessage tone="success">
          If that account exists, a reset link is on its way to its email. If it’s not in your inbox, check Junk or Spam.
        </FormMessage>
      ) : null}

      <TextField
        label="Email or username"
        value={email}
        onChangeText={setEmail}
        onBlur={() => setTouched(true)}
        error={emailError}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username"
        keyboardType="email-address"
        textContentType="username"
        placeholder="you@example.com or @username"
        returnKeyType="go"
        onSubmitEditing={onSubmit}
      />

      <Pressable onPress={() => router.push('/recover')} style={styles.recoverLink}>
        <ThemedText type="linkPrimary">Lost access to your email?</ThemedText>
      </Pressable>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  recoverLink: { alignSelf: 'center', paddingVertical: 8 },
});
