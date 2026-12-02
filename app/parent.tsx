import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import {
  decideEmailLink,
  RELATIONS,
  viewEmailLink,
  deleteChildByLink,
  withdrawEmailLink,
  type EmailLinkView,
  type Relation,
} from '@/lib/parent-approval';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * joinphixr.com/parent?t=… — the page a parent opens from the email when their child
 * asked to make their account public. No Phixr account needed: they give their name, how
 * they're related, the email the link came to and their date of birth, then allow or
 * decline. The same link withdraws an approval later.
 */
export default function ParentApprovalPage() {
  const { t } = useLocalSearchParams<{ t?: string }>();
  const theme = useTheme();
  const token = typeof t === 'string' ? t : '';

  const [view, setView] = useState<EmailLinkView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [relation, setRelation] = useState<Relation | null>(null);
  const [email, setEmail] = useState('');
  const [day, setDay] = useState('');
  const [month, setMonth] = useState('');
  const [year, setYear] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) {
      setLoadError('This link isn’t complete. Open it again from the email.');
      return;
    }
    try {
      setView(await viewEmailLink(token));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'This link isn’t valid.');
    }
  }, [token]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount data-loader
    void load();
  }, [load]);

  const dob = (() => {
    const d = Number(day),
      m = Number(month),
      y = Number(year);
    if (!d || !m || !y || year.length !== 4 || m > 12 || d > 31) return null;
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  })();

  async function decide(approve: boolean) {
    if (busy) return;
    setError(null);
    if (approve) {
      if (name.trim().length < 2) return setError('Enter your name.');
      if (!relation) return setError('Choose how you’re related.');
      if (!email.trim()) return setError('Enter your email address.');
      if (!dob) return setError('Enter your date of birth.');
      if (!confirmed) return setError('Tick the box to confirm you’re their parent or guardian.');
    }
    setBusy(true);
    try {
      const { result } = await decideEmailLink(token, {
        approve,
        name,
        relation,
        email,
        dob,
        confirmed,
      });
      setDone(
        result === 'approved'
          ? join
            ? `Done. ${view?.child_name ? `${view.child_name}’s` : 'Their'} account is now active, private by default. You can pause or delete it at any time from the same link.`
            : `Done. ${view?.child_name ? `${view.child_name}’s` : 'Their'} account is now public. You can withdraw this at any time from the same link.`
          : result === 'declined'
            ? join
              ? 'Done. Their account stays hidden, and we’ve let them know.'
              : 'Done. Their account stays private. We’ve let them know.'
            : 'This request has already been answered or has expired.',
      );
      await load();
    } catch (e) {
      setError(cap(e instanceof Error ? e.message : 'Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (busy) return;
    setBusy(true);
    try {
      const { ok } = await withdrawEmailLink(token);
      setDone(
        !ok
          ? 'There was no approval to withdraw.'
          : join
            ? 'Their account is paused: nobody can see it until a parent agrees again. We’ve let them know.'
            : 'Approval withdrawn. Their account is private again, and we’ve let them know.',
      );
      await load();
    } catch (e) {
      setError(cap(e instanceof Error ? e.message : 'Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function deleteChild() {
    if (busy) return;
    if (
      typeof window !== 'undefined' &&
      !window.confirm('Delete their account and everything in it? This can’t be undone.')
    )
      return;
    setBusy(true);
    try {
      await deleteChildByLink(token);
      setDone('Their account and everything in it has been deleted.');
      setView(null);
      setLoadError('This account has been deleted.');
    } catch (e) {
      setError(cap(e instanceof Error ? e.message : 'Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  const join = view?.purpose === 'join';
  const who = view ? `${view.child_name} (@${view.child_handle})` : '';

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Parent approval' }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {loadError ? (
          <FormMessage tone="error">{loadError}</FormMessage>
        ) : !view ? (
          <ActivityIndicator color={theme.textSecondary} />
        ) : (
          <>
            <View style={styles.child}>
              <Avatar uri={view.child_avatar_url} name={view.child_name} size={64} />
              <ThemedText type="subtitle" style={styles.center}>
                {view.status === 'approved'
                  ? join
                    ? `${who} has a Phixr account`
                    : `${who} has a public account`
                  : view.status === 'pending' && !view.expired
                    ? join
                      ? `${who} wants a Phixr account`
                      : `${who} wants a public account`
                    : who}
              </ThemedText>
            </View>

            {done ? <FormMessage tone="success">{done}</FormMessage> : null}

            {view.status === 'pending' && !view.expired ? (
              <>
                <ThemedText themeColor="textSecondary">
                  {join
                    ? 'Where your child lives, a parent or guardian needs to agree before they can use Phixr. Until you do, their account is hidden. Teen accounts start private, and adults can’t message them. You can pause or delete their account at any time with this same link.'
                    : 'Where your child lives, Phixr accounts at their age stay private unless a parent or guardian agrees. If you allow it, people who don’t follow them will be able to see their posts. Adults still can’t message them. You can change your mind at any time with this same link.'}
                </ThemedText>
                <TextField
                  label="Your name"
                  value={name}
                  onChangeText={setName}
                  autoComplete="name"
                  maxLength={80}
                />
                <ThemedText type="smallBold">How are you related?</ThemedText>
                <View style={styles.chips}>
                  {RELATIONS.map((r) => (
                    <Chip
                      key={r.value}
                      label={r.label}
                      selected={relation === r.value}
                      onPress={() => setRelation(r.value)}
                    />
                  ))}
                </View>
                <TextField
                  label="Your email"
                  hint="The address this link was sent to."
                  value={email}
                  onChangeText={setEmail}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  autoComplete="email"
                />
                <ThemedText type="smallBold">Your date of birth</ThemedText>
                <View style={styles.dob}>
                  <TextField
                    label=""
                    placeholder="DD"
                    value={day}
                    onChangeText={setDay}
                    keyboardType="number-pad"
                    maxLength={2}
                    style={styles.dobPart}
                  />
                  <TextField
                    label=""
                    placeholder="MM"
                    value={month}
                    onChangeText={setMonth}
                    keyboardType="number-pad"
                    maxLength={2}
                    style={styles.dobPart}
                  />
                  <TextField
                    label=""
                    placeholder="YYYY"
                    value={year}
                    onChangeText={setYear}
                    keyboardType="number-pad"
                    maxLength={4}
                    style={styles.dobYear}
                  />
                </View>
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: confirmed }}
                  onPress={() => setConfirmed((c) => !c)}
                  style={styles.tick}>
                  <Ionicons
                    name={confirmed ? 'checkbox' : 'square-outline'}
                    size={22}
                    color={confirmed ? BRAND.accent : theme.text}
                  />
                  <ThemedText style={styles.tickText}>
                    I’m {view.child_name}’s parent or legal guardian, and I’m 18 or over.
                    {join ? ' I agree to them having a Phixr account.' : ''}
                  </ThemedText>
                </Pressable>
                {error ? <FormMessage tone="error">{error}</FormMessage> : null}
                <Button title="Allow" onPress={() => decide(true)} loading={busy} />
                <Button
                  title="Don’t allow"
                  variant="secondary"
                  onPress={() => decide(false)}
                  disabled={busy}
                />
              </>
            ) : view.status === 'approved' ? (
              <>
                <ThemedText themeColor="textSecondary">
                  {join
                    ? 'You agreed to this account. Pausing it hides it until a parent agrees again; deleting removes it and everything in it.'
                    : 'You allowed this. If you change your mind, withdraw it and their account goes back to private.'}
                </ThemedText>
                {error ? <FormMessage tone="error">{error}</FormMessage> : null}
                <Button
                  title={join ? 'Pause their account' : 'Withdraw approval'}
                  variant="secondary"
                  onPress={withdraw}
                  loading={busy}
                />
                {join ? (
                  <Button
                    title="Delete their account"
                    variant="secondary"
                    onPress={deleteChild}
                    disabled={busy}
                  />
                ) : null}
              </>
            ) : done ? null : (
              <>
                <FormMessage tone="info">
                  {view.expired
                    ? 'This request has expired. They can send a new one from the app.'
                    : view.status === 'declined'
                      ? 'You didn’t allow this. Their account stays private.'
                      : view.status === 'withdrawn'
                        ? join
                          ? 'You paused their account. Nobody can see it until a parent agrees again.'
                          : 'You withdrew this approval. Their account is private.'
                        : 'This request was taken back.'}
                </FormMessage>
                {join && view.status === 'withdrawn' ? (
                  <Button
                    title="Delete their account"
                    variant="secondary"
                    onPress={deleteChild}
                    disabled={busy}
                  />
                ) : null}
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
  content: { padding: 24, gap: 14, maxWidth: 560, width: '100%', alignSelf: 'center' },
  child: { alignItems: 'center', gap: 10, marginBottom: 6 },
  center: { textAlign: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dob: { flexDirection: 'row', gap: 8 },
  dobPart: { width: 64 },
  dobYear: { width: 96 },
  tick: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  tickText: { flex: 1 },
});
