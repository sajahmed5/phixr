import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ApplicationSummary } from '@/components/business/application-summary';
import { ProofPanel } from '@/components/proof/proof-panel';
import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import {
  applicationError,
  getApplicationMessages,
  isEditable,
  sendApplicationMessage,
  STATUS_TITLE,
  type ApplicationMessage,
  type ApplicationStatus,
  type BusinessApplication,
} from '@/lib/business-application';
import { formatRelative } from '@/lib/relative-time';
import { useTeamNews } from '@/lib/use-team-news';

const EXPLAIN: Record<ApplicationStatus, string> = {
  draft: 'Finish your details and send them to us again.',
  submitted: 'We reply within 2 working days. You can post while you wait.',
  more_info: 'Change what’s needed below and send it again. You can keep posting.',
  approved: 'Your orange tick shows next to your name. Your places are approved separately.',
  rejected: 'You can change your details and apply again.',
  withdrawn: 'You can apply again.',
};

const EDIT_LABEL: Partial<Record<ApplicationStatus, string>> = {
  draft: 'Continue',
  more_info: 'Update and send again',
  rejected: 'Apply again',
  withdrawn: 'Apply again',
};

/** A sent application: where it is, why, and a way to write to the team. */
export function ApplicationStatusView({
  application: a,
  onEdit,
  onExit,
  atSignup,
}: {
  application: BusinessApplication;
  onEdit: () => void;
  onExit: () => void;
  atSignup: boolean;
}) {
  const theme = useTheme();
  const router = useRouter();
  const decided = a.status !== 'submitted' && a.status !== 'draft';
  const editable = isEditable(a.status);
  const good = a.status === 'approved' || a.status === 'submitted';
  return (
    <AuthScreen
      title="Your application"
      subtitle={a.trading_name}
      onBack={atSignup ? undefined : onExit}
      closeIcon
      footer={
        editable || atSignup || a.status === 'approved' ? (
          <>
            {a.status === 'approved' && !atSignup ? (
              <Button title="Change areas, website or how you work" variant="secondary" onPress={onEdit} />
            ) : null}
            {editable ? <Button title={EDIT_LABEL[a.status] ?? 'Continue'} onPress={onEdit} /> : null}
            {atSignup ? (
              <Button title="Continue" variant={editable ? 'secondary' : 'primary'} onPress={onExit} />
            ) : null}
          </>
        ) : undefined
      }>
      <View style={[styles.card, { borderColor: good ? BRAND.accent : theme.border }]}>
        <ThemedText type="default" style={styles.bold}>
          {STATUS_TITLE[a.status]}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {EXPLAIN[a.status]}
        </ThemedText>
        {a.decision_reason && decided && a.status !== 'approved' ? (
          <FormMessage tone="info">{`From the Phixr team: ${a.decision_reason}`}</FormMessage>
        ) : null}
      </View>

      {a.submitted_at ? (
        <View style={styles.steps}>
          <StatusStep done label="Sent" detail={formatRelative(a.submitted_at)} />
          <StatusStep done={decided} label="Checked by the Phixr team" />
          <StatusStep done={a.status === 'approved'} label="Approved" />
        </View>
      ) : null}

      {a.submitted_at && !atSignup && (a.works.includes('customers_visit') || a.works.includes('office')) ? (
        <Button title="Your places" variant="secondary" onPress={() => router.push('/business/places')} />
      ) : null}

      {!atSignup && (a.status === 'submitted' || a.status === 'more_info') ? (
        <View style={styles.messages}>
          <ThemedText type="smallBold">Proof</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {(a.country ?? 'GB') !== 'GB'
              ? 'Add a photo of your registration certificate, or a live video, to help us check. An account email at your own web address helps too.'
              : a.company_number
              ? 'Add a document or a live video to help us check. An account email at your own web address helps too.'
              : 'Without a company number we need a document or a live video. An account email at your own web address helps too.'}
          </ThemedText>
          <ProofPanel subject="company" subjectId={null} name={a.trading_name} />
        </View>
      ) : null}

      {/* Not at sign-up: the application has only just been sent. */}
      {a.submitted_at && !atSignup ? <Messages /> : null}

      <ApplicationSummary fields={a} />
    </AuthScreen>
  );
}

function StatusStep({ done, label, detail }: { done: boolean; label: string; detail?: string }) {
  const theme = useTheme();
  return (
    <View style={styles.step} accessible accessibilityLabel={`${label}, ${done ? 'done' : 'not yet'}`}>
      <Ionicons
        name={done ? 'checkmark-circle' : 'ellipse-outline'}
        size={22}
        color={done ? BRAND.accent : theme.textSecondary}
      />
      <ThemedText type="small" themeColor={done ? 'text' : 'textSecondary'}>
        {label}
        {detail ? ` · ${detail}` : ''}
      </ThemedText>
    </View>
  );
}

function Messages() {
  const theme = useTheme();
  const [messages, setMessages] = useState<ApplicationMessage[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setMessages(await getApplicationMessages());
    } catch {
      // The form still works; the list fills in next time.
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount data-loader
    void load();
  }, [load]);
  useTeamNews(load);

  const send = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await sendApplicationMessage(text.trim());
      setText('');
      await load();
    } catch (e) {
      setError(applicationError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.messages}>
      <ThemedText type="smallBold">Message the Phixr team</ThemedText>
      {messages.map((m) => (
        <View
          key={m.id}
          style={[
            styles.bubble,
            { backgroundColor: theme.backgroundElement },
            m.from === 'business' ? styles.mine : styles.theirs,
          ]}>
          <ThemedText type="small" themeColor="textSecondary">
            {m.from === 'phixr' ? 'Phixr team' : 'You'} · {formatRelative(m.at)}
          </ThemedText>
          <ThemedText type="small">{m.message}</ThemedText>
        </View>
      ))}
      <TextField
        label=""
        accessibilityLabel="Your message"
        placeholder="Ask a question or tell us more"
        value={text}
        onChangeText={setText}
        multiline
        maxLength={1000}
      />
      {error ? <FormMessage tone="error">{error}</FormMessage> : null}
      <Button title="Send message" variant="outline" onPress={send} loading={busy} disabled={!text.trim()} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1.5, borderRadius: 14, padding: 14, gap: 8 },
  bold: { fontWeight: '700' },
  steps: { gap: 10 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  messages: { gap: 10 },
  bubble: { borderRadius: 14, padding: 12, gap: 2, maxWidth: '88%' },
  mine: { alignSelf: 'flex-end' },
  theirs: { alignSelf: 'flex-start' },
});
