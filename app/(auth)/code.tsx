import { useState } from 'react';
import { Pressable } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useAuth } from '@/lib/auth-context';
import { isOnline } from '@/lib/connectivity';
import { enterCode, recoverWithBackupCode } from '@/lib/security';

/**
 * Two-step login: the password was right, and the code is still to come. The server
 * refuses everything else until then. Reached only through the root guard.
 */
export default function CodeScreen() {
  const { signOut, reload } = useAuth();
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = backup ? code.trim().length >= 11 : code.trim().length === 6;

  const go = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      if (backup) {
        await recoverWithBackupCode(code.trim().toUpperCase());
        reload();
      } else {
        // The guard moves on once the session has its code.
        await enterCode(code);
      }
    } catch (e) {
      if (e instanceof Error && e.message === 'no_factor') reload(); // turned off elsewhere
      else if (!isOnline()) setError('Couldn’t connect. Check your connection and try again.');
      else if (backup) setError('That backup code didn’t work. Each one works once and looks like ABC12-DE345.');
      else setError('That code didn’t match. Use the newest one in your app.');
    } finally {
      setBusy(false);
    }
  };

  const swap = () => {
    setBackup((b) => !b);
    setCode('');
    setError(null);
  };

  const leave = async () => {
    setBusy(true);
    try {
      await signOut();
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthScreen
      brand
      title={backup ? 'Use a backup code' : 'Enter your code'}
      subtitle={
        backup
          ? 'This signs you in and removes your old authenticator. You can set up a new one in Security.'
          : 'Open your authenticator app and type the 6-digit code for Phixr.'
      }
      footer={
        <>
          {error ? <FormMessage tone="error">{error}</FormMessage> : null}
          <Button title={backup ? 'Sign in' : 'Continue'} onPress={go} loading={busy} disabled={!ready} />
          <Button title="Sign out" variant="secondary" onPress={() => void leave()} disabled={busy} />
        </>
      }>
      <TextField
        key={backup ? 'backup' : 'code'}
        label={backup ? 'Backup code' : 'Code'}
        placeholder={backup ? 'ABC12-DE345' : '123456'}
        value={code}
        onChangeText={(v) => {
          setError(null);
          setCode(backup ? v : v.replace(/\D/g, '').slice(0, 6));
        }}
        keyboardType={backup ? 'default' : 'number-pad'}
        textContentType="oneTimeCode"
        autoComplete={backup ? 'off' : 'one-time-code'}
        autoCapitalize="characters"
        autoCorrect={false}
        autoFocus
        maxLength={backup ? 11 : 6}
        returnKeyType="go"
        onSubmitEditing={go}
      />
      <Pressable accessibilityRole="button" onPress={swap} hitSlop={8}>
        <ThemedText type="linkPrimary">{backup ? 'Use the app instead' : 'Use a backup code'}</ThemedText>
      </Pressable>
      {backup ? (
        <ThemedText type="small" themeColor="textSecondary">
          Lost both? Email support@joinphixr.com from your account’s email.
        </ThemedText>
      ) : null}
    </AuthScreen>
  );
}
