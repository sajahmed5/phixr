import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, AppState, ScrollView, StyleSheet, View } from 'react-native';

import { AccountSwitcher } from '@/components/account-switcher';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { confirm, notify } from '@/lib/confirm';
import {
  approvalError,
  askParentAccount,
  askParentEmail,
  cancelParentRequest,
  getMyJoinStatus,
  type JoinStatus,
} from '@/lib/parent-approval';
import { listAccounts } from '@/lib/accounts';
import { deleteAccount } from '@/lib/profile';

/**
 * The only screen a waiting account sees (20261202140000_parent_consent_signup): where the
 * law needs a parent to agree before a child uses Phixr, the account is invisible and can't
 * post, follow or message until they do. Unanswered for 14 days, it's deleted.
 */
export default function ParentJoinScreen() {
  // A fresh screen for each account, so switching between two waiting accounts never
  // shows one's request on the other.
  const { session } = useAuth();
  return <WaitingForParent key={session?.user.id ?? 'none'} />;
}

function WaitingForParent() {
  const theme = useTheme();
  const { reload, signOut } = useAuth();
  const [info, setInfo] = useState<JoinStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [how, setHow] = useState<'account' | 'email'>('account');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  // Other accounts on this phone (a parent's, say) stay reachable while this one waits.
  const [otherAccounts, setOtherAccounts] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  const load = useCallback(async () => {
    const s = await getMyJoinStatus().catch(() => null);
    setLoadFailed(s === null);
    if (s) setInfo(s);
    // Approved: refresh the profile and the app moves on by itself.
    if (s && !s.waiting) reload();
  }, [reload]);

  useEffect(() => {
    void listAccounts().then((list) => setOtherAccounts(list.length > 1));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount data-loader
    void load();
    // Check again whenever the app comes back to the front, and every 30 seconds.
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') void load();
    });
    const t = setInterval(() => void load(), 30_000);
    return () => {
      sub.remove();
      clearInterval(t);
    };
  }, [load]);

  const accountOnly = info?.account_only === true;
  const route = accountOnly ? 'account' : how;

  async function send() {
    if (busy) return;
    const v = value.trim();
    setError(null);
    if (!v) return setError(route === 'account' ? 'Enter their username.' : 'Enter their email address.');
    setBusy(true);
    try {
      if (route === 'account') {
        await askParentAccount(v, 'join');
        setSent(`We’ve asked @${v.replace(/^@/, '')}. They’ll get an alert in Phixr.`);
      } else {
        await askParentEmail(v, 'join');
        setSent(`We’ve emailed ${v}. The link works for 7 days. If they can’t see it, ask them to check Junk or Spam.`);
      }
      setValue('');
      await load();
    } catch (e) {
      setError(approvalError(e, e instanceof Error ? e.message : 'Couldn’t send the request. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function askSomeoneElse() {
    setBusy(true);
    try {
      await cancelParentRequest();
      setSent(null);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function deleteMine() {
    const ok = await confirm(
      'Delete your account?',
      'Your account and everything in it will be deleted. You can sign up again later.',
      'Delete',
    );
    if (!ok) return;
    try {
      await deleteAccount();
    } catch {
      notify('Couldn’t delete', 'Something went wrong. Try again.');
    }
  }

  const deleteOn = info?.delete_after ? new Date(info.delete_after).toLocaleDateString() : null;

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Ask a parent', headerBackVisible: false, gestureEnabled: false }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {!info && loadFailed ? (
          <>
            <FormMessage tone="error">Couldn’t check your account. Check your connection and try again.</FormMessage>
            <Button title="Try again" onPress={() => void load()} />
            <Button title="Sign out" variant="secondary" onPress={() => void signOut()} />
          </>
        ) : !info ? (
          <ActivityIndicator color={theme.textSecondary} />
        ) : (
          <>
            <ThemedText type="subtitle">
              {info.paused ? 'Your parent paused your account' : 'One more step'}
            </ThemedText>
            <ThemedText themeColor="textSecondary">
              {info.paused
                ? 'Nobody can see your account until a parent agrees again.'
                : 'Where you live, a parent or guardian needs to agree before you can use Phixr. Your account is made, but nobody can see it and you can’t post or message until they agree.'}
            </ThemedText>

            {sent ? <FormMessage tone="success">{sent}</FormMessage> : null}

            {info.status === 'pending' ? (
              <>
                <FormMessage tone="info">
                  {info.parent_handle ? `Waiting for @${info.parent_handle} to answer.` : 'Waiting for your parent to answer the email.'}
                </FormMessage>
                <Button title="Check again" onPress={() => void load()} />
                <Button title="Ask someone else" variant="secondary" onPress={askSomeoneElse} loading={busy} />
              </>
            ) : (
              <>
                {info.status === 'declined' ? (
                  <FormMessage tone="info">Your parent didn’t agree. You can ask again, or ask someone else.</FormMessage>
                ) : null}
                {accountOnly ? (
                  <ThemedText themeColor="textSecondary">
                    Where you live, your parent or guardian needs to agree from their own Phixr account.
                  </ThemedText>
                ) : (
                  <View style={styles.chips}>
                    <Chip label="They’re on Phixr" selected={how === 'account'} onPress={() => setHow('account')} />
                    <Chip label="Email them" selected={how === 'email'} onPress={() => setHow('email')} />
                  </View>
                )}
                <TextField
                  label={route === 'account' ? 'Their username' : 'Their email address'}
                  hint={
                    route === 'account'
                      ? 'They must be 18 or over. They’ll get an alert to agree.'
                      : 'Use your parent’s own email. They’ll get a link — you won’t see it.'
                  }
                  value={value}
                  onChangeText={setValue}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType={route === 'email' ? 'email-address' : 'default'}
                  placeholder={route === 'account' ? '@username' : 'name@example.com'}
                />
                {error ? <FormMessage tone="error">{error}</FormMessage> : null}
                <Button title="Send request" onPress={send} loading={busy} />
              </>
            )}

            {!info.paused && deleteOn ? (
              <ThemedText type="small" themeColor="textSecondary">
                {`If nobody agrees by ${deleteOn}, your account and everything in it is deleted.`}
              </ThemedText>
            ) : null}
            {otherAccounts ? (
              <Button title="Switch account" variant="secondary" onPress={() => setSwitcherOpen(true)} />
            ) : null}
            <Button title="Delete my account" variant="secondary" onPress={deleteMine} />
            <Button title="Sign out" variant="secondary" onPress={() => void signOut()} />
          </>
        )}
      </ScrollView>
      <AccountSwitcher visible={switcherOpen} onClose={() => setSwitcherOpen(false)} />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: 20, gap: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
