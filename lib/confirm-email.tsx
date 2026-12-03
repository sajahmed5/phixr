import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, AppState, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { notify } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { useCooldown } from '@/lib/use-cooldown';
import { validateEmail } from '@/lib/validation';

/**
 * Before the email is confirmed you can look around, like and follow. Anything that others
 * see waits: call `ask()` there, which shows "Confirm your email first" and says whether it
 * did. The server refuses them too (see the email_later migration).
 */
type Ctx = {
  /** Signed in, and the email isn't confirmed yet. */
  needed: boolean;
  /**
   * Shows the message if it's needed. True = stop here. `over` = from a sheet or a screen
   * shown over the app, where iOS can't put a second sheet up: a plain alert instead.
   */
  ask: (over?: 'over') => boolean;
  open: (changing?: boolean) => void;
  resend: () => Promise<void>;
  resendIn: number;
};
const ConfirmEmailContext = createContext<Ctx>({
  needed: false,
  ask: () => false,
  open: () => {},
  resend: async () => {},
  resendIn: 0,
});
export const useConfirmEmail = () => useContext(ConfirmEmailContext);

/** The server's refusal, for screens that reach it some other way. */
export const isConfirmEmailError = (e: unknown) =>
  !!e && typeof e === 'object' && 'message' in e && String(e.message).includes('confirm_email');

const COOLDOWN_SECONDS = 60;

const whyText = (email: string) =>
  `You can look around, like and follow now. Posting and messaging start once your email is confirmed. The link went to ${email}.`;

/** Asks for a corrected address. Throws words for the person. */
async function fixEmail(email: string): Promise<void> {
  const { error } = await supabase.functions.invoke('fix-email', { body: { email } });
  if (error) {
    let code = '';
    try {
      const ctx = (error as { context?: Response }).context;
      code = ctx ? String(((await ctx.json()) as { error?: string }).error ?? '') : '';
    } catch {
      // offline
    }
    if (code === 'rate_limited') throw new Error('You’ve changed it several times today. Try again tomorrow.');
    if (code === 'already_confirmed') return void (await supabase.auth.refreshSession());
    throw new Error('Couldn’t change it. Check your connection and try again.');
  }
  await supabase.auth.refreshSession();
}

export function ConfirmEmailProvider({ children }: { children: ReactNode }) {
  const { status, user, emailVerified, resendVerification, refreshEmailCheck } = useAuth();
  const needed = !!user?.email && !emailVerified && (status === 'ready' || status === 'onboarding');
  const [sheet, setSheet] = useState<null | 'why' | 'change'>(null);
  const cooldown = useCooldown();
  const email = user?.email ?? '';

  // Confirmed on another device, or in the browser: this session finds out on its return.
  useEffect(() => {
    if (!needed) return;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void refreshEmailCheck().catch(() => {});
    });
    return () => sub.remove();
  }, [needed, refreshEmailCheck]);

  const resend = useCallback(async () => {
    if (!email) return;
    if (cooldown.active) throw new Error(`We’ve just sent one. Try again in ${cooldown.remaining} seconds.`);
    const { error } = await resendVerification(email);
    if (error) throw new Error('Couldn’t send it. Try again in a bit.');
    cooldown.start(COOLDOWN_SECONDS);
  }, [cooldown, email, resendVerification]);

  const open = useCallback((changing = false) => setSheet(changing ? 'change' : 'why'), []);
  const ask = useCallback(
    (over?: 'over') => {
      if (!needed) return false;
      if (!over) {
        setSheet('why');
        return true;
      }
      Alert.alert('Confirm your email first', whyText(email), [
        { text: 'Not now', style: 'cancel' },
        {
          text: 'Send again',
          onPress: () => {
            resend()
              .then(() => notify('Sent', 'Check your inbox and spam.'))
              .catch((e) => notify('Couldn’t send it', e instanceof Error ? e.message : 'Try again in a bit.'));
          },
        },
      ]);
      return true;
    },
    [needed, email, resend],
  );

  const value = useMemo<Ctx>(
    () => ({ needed, ask, open, resend, resendIn: cooldown.active ? cooldown.remaining : 0 }),
    [needed, ask, open, resend, cooldown.active, cooldown.remaining],
  );

  return (
    <ConfirmEmailContext.Provider value={value}>
      {children}
      {needed && sheet ? (
        <ConfirmEmailSheet
          email={email}
          start={sheet}
          resend={resend}
          resendIn={value.resendIn}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </ConfirmEmailContext.Provider>
  );
}

function ConfirmEmailSheet({
  email,
  start,
  resend,
  resendIn,
  onClose,
}: {
  email: string;
  start: 'why' | 'change';
  resend: () => Promise<void>;
  resendIn: number;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState(start);
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const run = async (fn: () => Promise<void>, done: string) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      await fn();
      setNote({ tone: 'success', text: done });
      return true;
    } catch (e) {
      setNote({ tone: 'error', text: e instanceof Error ? e.message : 'Something went wrong. Try again.' });
    } finally {
      setBusy(false);
    }
    return false;
  };

  const change = async () => {
    const value = next.trim().toLowerCase();
    const wrong = validateEmail(value);
    if (wrong) return setNote({ tone: 'error', text: wrong });
    if (await run(() => fixEmail(value), `If we can use ${value}, a link is on its way to it. If it’s not in your inbox, check Junk or Spam.`)) {
      setNext('');
      setStep('why');
    }
  };

  return (
    <Modal transparent visible animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
        <View style={[styles.sheet, { backgroundColor: theme.background, paddingBottom: insets.bottom + 16 }]}>
          <ThemedText type="subtitle">{step === 'change' ? 'Change email' : 'Confirm your email first'}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {step === 'change'
              ? 'Type the right address and we’ll send the link there.'
              : whyText(email)}
          </ThemedText>
          {note ? <FormMessage tone={note.tone}>{note.text}</FormMessage> : null}
          {step === 'change' ? (
            <>
              <TextField
                label="Email"
                value={next}
                onChangeText={setNext}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                autoFocus
              />
              <Button title="Send the link" onPress={change} loading={busy} disabled={!next.trim()} />
              <Button title="Back" variant="secondary" onPress={() => setStep('why')} disabled={busy} />
            </>
          ) : (
            <>
              <Button
                title={resendIn > 0 ? `Send again in ${resendIn}s` : 'Send the link again'}
                onPress={() => run(resend, 'Sent. Check your inbox and spam.')}
                loading={busy}
                disabled={resendIn > 0}
              />
              <Button
                title="Change email"
                variant="secondary"
                onPress={() => {
                  setNote(null);
                  setStep('change');
                }}
                disabled={busy}
              />
              <Pressable onPress={onClose} accessibilityRole="button" hitSlop={8} style={styles.later}>
                <ThemedText type="small" themeColor="textSecondary">
                  Not now
                </ThemedText>
              </Pressable>
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, gap: 12 },
  later: { alignSelf: 'center', padding: 8 },
});
