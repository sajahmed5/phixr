import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { ProofPanel } from '@/components/proof/proof-panel';
import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useTheme } from '@/hooks/use-theme';
import { asLink, getTickRequest, saveTickRequest, submitTickRequest, tickError, type TickRequest } from '@/lib/account-review';
import { useAuth } from '@/lib/auth-context';
import { useConfirmEmail } from '@/lib/confirm-email';
import type { Proof } from '@/lib/proof';

const NEED_VIDEO = 'Record your video first.';

const SAY: Record<TickRequest['status'], { title: string; body: string }> = {
  draft: { title: 'Not sent yet', body: 'Finish below and send it to us.' },
  submitted: { title: 'Being checked', body: 'A person on the Phixr team looks at every request. We’ll tell you when it’s decided.' },
  more_info: { title: 'We need a bit more', body: 'Change what’s needed and send it again.' },
  approved: { title: 'You’re verified', body: 'Your orange tick shows next to your name.' },
  rejected: { title: 'Not verified', body: 'You can change your request and try again.' },
  withdrawn: { title: 'Your tick ended', body: 'You can ask again.' },
};

/** Ask for a person's tick: well-known people, 18 and over, decided by hand. */
export default function VerifyScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { profile } = useAuth();
  const { ask } = useConfirmEmail();
  const minor = profile?.age_band === 'minor';

  const [req, setReq] = useState<TickRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<'details' | 'video' | 'status'>('details');
  const [knownAs, setKnownAs] = useState('');
  const [why, setWhy] = useState('');
  const [links, setLinks] = useState(['', '', '']);
  const [hasVideo, setHasVideo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (minor) return;
    let alive = true;
    getTickRequest()
      .then((r) => {
        if (!alive) return;
        setReq(r);
        if (r) {
          setKnownAs(r.known_as);
          setWhy(r.why);
          setLinks([r.links[0] ?? '', r.links[1] ?? '', r.links[2] ?? '']);
          if (r.status !== 'draft') setStep('status');
        }
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [minor, attempt]);

  const onProofs = useCallback((all: Proof[]) => {
    const has = all.some((p) => p.kind === 'video');
    setHasVideo(has);
    // "Record your video first." goes once there is one.
    if (has) setError((e) => (e === NEED_VIDEO ? null : e));
  }, []);

  const saveDetails = async () => {
    const typed = links.map((l) => l.trim()).filter(Boolean);
    const full = typed.map(asLink);
    if (!knownAs.trim()) return setError('Add the name you’re known by.');
    if (!why.trim()) return setError('Tell us what you’re known for.');
    if (full.length === 0) return setError('Add at least one link.');
    if (full.some((l) => !l)) return setError('Check the links. Each should be a web address.');
    setBusy(true);
    setError(null);
    try {
      setReq(await saveTickRequest({ known_as: knownAs.trim(), why: why.trim(), links: full as string[] }));
      setStep('video');
    } catch (e) {
      setError(tickError(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!hasVideo) return setError(NEED_VIDEO);
    if (ask('over')) return;
    setBusy(true);
    setError(null);
    try {
      setReq(await submitTickRequest());
      setStep('status');
    } catch (e) {
      setError(tickError(e));
    } finally {
      setBusy(false);
    }
  };

  const header = <Stack.Screen options={{ headerShown: false }} />;

  if (minor) {
    return (
      <AuthScreen title="Verified people" subtitle="Ticks for people are for over-18s." onBack={() => router.back()}>
        {header}
        <View />
      </AuthScreen>
    );
  }
  if (loading || failed) {
    return (
      <AuthScreen title="Get verified" onBack={() => router.back()}>
        {header}
        {failed ? (
          <>
            <FormMessage tone="error">Couldn’t load this. Check your connection.</FormMessage>
            <Button
              title="Try again"
              onPress={() => {
                setFailed(false);
                setLoading(true);
                setAttempt((n) => n + 1);
              }}
            />
          </>
        ) : (
          <ActivityIndicator color={theme.textSecondary} />
        )}
      </AuthScreen>
    );
  }

  if (step === 'status' && req) {
    const editable = req.status !== 'submitted' && req.status !== 'approved';
    return (
      <AuthScreen
        title="Your request"
        subtitle={req.known_as}
        onBack={() => router.back()}
        closeIcon
        footer={
          editable ? (
            <Button
              title={req.status === 'more_info' ? 'Update and send again' : 'Ask again'}
              onPress={() => setStep('details')}
            />
          ) : undefined
        }>
        {header}
        <View style={[styles.card, { borderColor: theme.border }]}>
          <ThemedText type="default" style={styles.bold}>
            {SAY[req.status].title}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {SAY[req.status].body}
          </ThemedText>
          {req.decision_reason && editable ? (
            <FormMessage tone="info">{`From the Phixr team: ${req.decision_reason}`}</FormMessage>
          ) : null}
        </View>
      </AuthScreen>
    );
  }

  if (step === 'video') {
    return (
      <AuthScreen
        title="Show it’s you"
        subtitle="Record a short video of your face, saying the five numbers on screen."
        onBack={() => {
          setError(null);
          setStep('details');
        }}
        footer={
          <>
            {error ? <FormMessage tone="error">{error}</FormMessage> : null}
            <Button title="Send for checking" onPress={submit} loading={busy} />
          </>
        }>
        {header}
        <ProofPanel subject="person" subjectId={null} name={knownAs} onChange={onProofs} />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      title="Get verified"
      subtitle="For well-known people. Anyone over 18 can ask, and a person on the Phixr team decides."
      onBack={() => (req && req.status !== 'draft' ? setStep('status') : router.back())}
      footer={
        <>
          {error ? <FormMessage tone="error">{error}</FormMessage> : null}
          <Button title="Continue" onPress={saveDetails} loading={busy} />
        </>
      }>
      {header}
      {req?.decision_reason ? (
        <FormMessage tone="info">{`From the Phixr team: ${req.decision_reason}`}</FormMessage>
      ) : null}
      <TextField
        label="Name you’re known by"
        value={knownAs}
        onChangeText={setKnownAs}
        autoCapitalize="words"
        autoCorrect={false}
        maxLength={80}
      />
      <TextField
        label="What you’re known for"
        placeholder="e.g. Footballer for Corner Town"
        value={why}
        onChangeText={setWhy}
        multiline
        maxLength={500}
      />
      {links.map((l, i) => (
        <TextField
          key={i}
          label={i === 0 ? 'Links that show it’s you' : ''}
          accessibilityLabel={`Link ${i + 1}`}
          hint={i === 0 ? 'A news story, official website or another verified account.' : undefined}
          placeholder="e.g. instagram.com/you"
          value={l}
          onChangeText={(v) => setLinks((all) => all.map((x, j) => (j === i ? v : x)))}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          maxLength={190}
        />
      ))}
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1.5, borderRadius: 14, padding: 14, gap: 8 },
  bold: { fontWeight: '700' },
});
