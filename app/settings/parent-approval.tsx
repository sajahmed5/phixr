import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { useMyTeenRules } from '@/lib/teen-rules';
import {
  approvalError,
  askParentAccount,
  askParentEmail,
  cancelParentRequest,
  getMyParentApproval,
  relationLabel,
  type MyParentApproval,
} from '@/lib/parent-approval';

/**
 * Settings → Ask a parent. Where the teen's country asks for it (country_rules.parent_public_below),
 * their account stays private unless a parent or guardian
 * agrees (20261202120000_parent_approval). The parent can approve from their own Phixr
 * account, or from an email link — the link goes only to their inbox.
 */
export default function ParentApprovalScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { reload, user } = useAuth();
  // Where a parent must agree from their own Phixr account (India), there's no email option.
  const teenRules = useMyTeenRules(user?.id, true);
  const accountOnly = teenRules?.consent_account_only === true;
  const [info, setInfo] = useState<MyParentApproval | null>(null);
  const [failed, setFailed] = useState(false);
  const [how, setHow] = useState<'account' | 'email'>('account');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setInfo(await getMyParentApproval());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount data-loader
    void load();
  }, [load]);

  async function send() {
    if (busy) return;
    const v = value.trim();
    setError(null);
    if (!v) return setError(how === 'account' ? 'Enter their username.' : 'Enter their email address.');
    setBusy(true);
    try {
      if (how === 'account') {
        await askParentAccount(v);
        setSent(`We’ve asked @${v.replace(/^@/, '')}. They’ll get an alert in Phixr.`);
      } else {
        await askParentEmail(v);
        setSent(`We’ve emailed ${v}. The link works for 7 days. If they can’t see it, ask them to check Junk or Spam.`);
      }
      setValue('');
      await load();
    } catch (e) {
      setError(how === 'account' ? approvalError(e, 'Couldn’t send the request. Try again.') : approvalError(e, (e as Error).message));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await cancelParentRequest();
      setSent(null);
      await load();
    } finally {
      setBusy(false);
    }
  }

  const status = info?.status ?? null;
  const parent = info?.parent_handle ? `@${info.parent_handle}` : (info?.parent_name ?? 'your parent');

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Ask a parent' }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {failed ? (
          <FormMessage tone="error">Couldn’t load this. Check your connection and try again.</FormMessage>
        ) : !info ? (
          <ActivityIndicator color={theme.textSecondary} />
        ) : !info.under_16 ? (
          <FormMessage tone="info">You don’t need a parent’s approval — you can change this in Settings yourself.</FormMessage>
        ) : (
          <>
            <ThemedText themeColor="textSecondary">
              Where you live, accounts at your age stay private unless a parent or guardian agrees.
              If they do, people who don’t follow you will be able to see your posts. Your parent can
              change their mind at any time.
            </ThemedText>

            {sent ? <FormMessage tone="success">{sent}</FormMessage> : null}

            {status === 'approved' ? (
              <>
                <FormMessage tone="success">
                  {`Allowed by ${info.parent_name ?? parent}${info.parent_relation ? ` (${relationLabel(info.parent_relation)})` : ''}. You can switch Private account on or off in Settings.`}
                </FormMessage>
                <Button
                  title="Back to Settings"
                  variant="secondary"
                  onPress={() => {
                    reload();
                    router.back();
                  }}
                />
              </>
            ) : status === 'pending' ? (
              <>
                <FormMessage tone="info">{`Waiting for ${parent} to answer.`}</FormMessage>
                <Button title="Take the request back" variant="secondary" onPress={cancel} loading={busy} />
              </>
            ) : (
              <>
                {status === 'declined' ? (
                  <FormMessage tone="info">{`${parent} didn’t allow it last time. You can ask again.`}</FormMessage>
                ) : status === 'withdrawn' ? (
                  <FormMessage tone="info">{`${parent} withdrew their approval, so your account is private.`}</FormMessage>
                ) : null}
                {accountOnly ? (
                  <ThemedText themeColor="textSecondary">
                    Where you live, your parent or guardian needs to agree from their own Phixr account.
                  </ThemedText>
                ) : (
                  <>
                    <ThemedText type="smallBold">How should we ask them?</ThemedText>
                    <View style={styles.chips}>
                      <Chip label="They’re on Phixr" selected={how === 'account'} onPress={() => setHow('account')} />
                      <Chip label="Email them" selected={how === 'email'} onPress={() => setHow('email')} />
                    </View>
                  </>
                )}
                <TextField
                  label={how === 'account' ? 'Their username' : 'Their email address'}
                  hint={
                    how === 'account'
                      ? 'They must be 18 or over. They’ll get an alert to approve.'
                      : 'Use your parent’s own email. They’ll get a link to approve — you won’t see it.'
                  }
                  value={value}
                  onChangeText={setValue}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType={how === 'email' ? 'email-address' : 'default'}
                  placeholder={how === 'account' ? '@username' : 'name@example.com'}
                />
                {error ? <FormMessage tone="error">{error}</FormMessage> : null}
                <Button title="Send request" onPress={send} loading={busy} />
              </>
            )}
          </>
        )}
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: 20, gap: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
