import type { EmailOtpType } from '@supabase/supabase-js';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { BRAND } from '@/constants/config';
import { track } from '@/lib/analytics';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';

/**
 * Email confirmation landing page: https://joinphixr.com/auth/confirm?token_hash=…&type=…
 *
 * The Supabase email templates link here (not to supabase.co), so on a phone with Phixr
 * installed the link is a universal link and opens the APP, which confirms the email and
 * signs the person in. Without the app it does the same on the website. Once there's a
 * session, the root auth guard routes on (profile setup, onboarding or the feed).
 */
const TYPES: EmailOtpType[] = ['signup', 'email', 'email_change', 'invite', 'magiclink'];

export default function ConfirmEmailScreen() {
  const router = useRouter();
  const { refreshEmailCheck, session } = useAuth();
  const { token_hash: tokenHash, type } = useLocalSearchParams<{ token_hash?: string; type?: string }>();
  // The link this screen is working on. A second link tapped while the screen is still open
  // (say after an old one failed) arrives as new params on the same screen, so each new link
  // starts again instead of being ignored.
  const current = useRef<string | null>(null);
  const [state, setState] = useState<'working' | 'done' | 'half' | 'failed'>('working');

  useEffect(() => {
    const link = `${tokenHash ?? ''}|${type ?? ''}`;
    if (current.current === link) return;
    current.current = link;
    const stale = () => current.current !== link;
    setState('working');
    void (async () => {
      const otpType = (TYPES.includes(type as EmailOtpType) ? type : 'email') as EmailOtpType;
      if (!tokenHash) {
        setState('failed');
        return;
      }
      const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: otpType });
      if (stale()) return;
      if (error) {
        setState('failed');
        return;
      }
      // Email change with "Secure email change" on: BOTH addresses get a link, and the
      // first one tapped is accepted without finishing the change (no session comes back).
      if (otpType === 'email_change' && !data.session) {
        setState('half');
        return;
      }
      // Phixr's own record (20261202070000): this login came from the email link, which is
      // what confirm_my_email() needs to see before it ends the wait.
      const { data: ok, error: checkError } = await supabase.rpc('confirm_my_email');
      if (stale()) return;
      if (checkError || ok !== true) {
        setState('failed');
        return;
      }
      await refreshEmailCheck().catch(() => {});
      if (stale()) return;
      track('email_verified');
      setState('done');
      // The auth guard picks up the new session; nudge it along in case this screen is
      // the only one on the stack.
      setTimeout(() => router.replace('/(tabs)'), 600);
    })();
  }, [tokenHash, type, router, refreshEmailCheck]);

  if (state === 'failed') {
    return (
      <AuthScreen
        brand
        title="This link didn’t work"
        subtitle={
          session
            ? 'It may have expired, been used already, or been sent to an address you’ve since changed. The newest link we sent will work.'
            : 'It may have expired or already been used. If you’ve already confirmed your email, just log in.'
        }>
        <View style={{ gap: 12 }}>
          {session ? (
            <Button title="Continue" onPress={() => router.replace('/(tabs)')} />
          ) : (
            <Button title="Log in" onPress={() => router.replace('/(auth)/login')} />
          )}
        </View>
      </AuthScreen>
    );
  }

  if (state === 'half') {
    return (
      <AuthScreen
        brand
        title="One more step"
        subtitle="That address is confirmed. Now tap the link we sent to your other email address to finish changing your login email.">
        <View style={{ gap: 12 }}>
          <Button title="Back to Phixr" onPress={() => router.replace('/(tabs)')} />
        </View>
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      brand
      title={state === 'done' ? 'Email confirmed' : 'Confirming your email…'}
      subtitle={state === 'done' ? 'Taking you to Phixr…' : undefined}>
      <View style={{ alignItems: 'center', paddingVertical: 24 }}>
        {state === 'done' ? (
          <FormMessage tone="success">You’re all set.</FormMessage>
        ) : (
          <ActivityIndicator color={BRAND.accent} />
        )}
      </View>
    </AuthScreen>
  );
}
