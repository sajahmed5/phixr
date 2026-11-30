import { Stack, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useTheme } from '@/hooks/use-theme';
import { answerNameReview, getNameReview, tickError, type NameReview } from '@/lib/account-review';

/** A moderator asked about a new name on an account with a tick. Three days to answer. */
export default function NameReviewScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [review, setReview] = useState<NameReview | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getNameReview()
      .then((r) => alive && setReview(r))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  const send = async () => {
    if (!review || !text.trim()) return setError('Write your answer first.');
    setBusy(true);
    setError(null);
    try {
      await answerNameReview(review.id, text.trim());
      const answered: NameReview = { ...review, status: 'answered', response: text.trim() };
      // A name and a handle can both be asked about.
      const next = await getNameReview().catch(() => null);
      setText('');
      setReview(next && next.status === 'asked' && next.id !== review.id ? next : answered);
    } catch (e) {
      setError(tickError(e));
    } finally {
      setBusy(false);
    }
  };

  const by = review?.respond_by
    ? new Date(review.respond_by).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <AuthScreen
      title="Your new name"
      onBack={() => router.back()}
      footer={
        review?.status === 'asked' ? (
          <>
            {error ? <FormMessage tone="error">{error}</FormMessage> : null}
            <Button title="Send my answer" onPress={send} loading={busy} />
          </>
        ) : undefined
      }>
      <Stack.Screen options={{ headerShown: false }} />
      {failed ? (
        <FormMessage tone="error">Couldn’t load this. Check your connection and open it again.</FormMessage>
      ) : review === undefined ? (
        <ActivityIndicator color={theme.textSecondary} />
      ) : review === null ? (
        <ThemedText type="default" themeColor="textSecondary">
          There&apos;s nothing to answer.
        </ThemedText>
      ) : (
        <>
          <ThemedText type="default">
            You changed your {review.field === 'handle' ? 'handle' : 'name'} from “{review.old_value}” to “
            {review.new_value}”.
          </ThemedText>
          {review.message ? <FormMessage tone="info">{`From the Phixr team: ${review.message}`}</FormMessage> : null}
          {review.status === 'answered' ? (
            <>
              <ThemedText type="default">Thanks. We&apos;ll look at your answer and tell you.</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                You said: {review.response}
              </ThemedText>
            </>
          ) : (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                {by ? `Answer by ${by}. ` : ''}Your tick stays until then.
              </ThemedText>
              <TextField
                label="Why did you change it?"
                value={text}
                onChangeText={setText}
                multiline
                maxLength={1000}
              />
            </>
          )}
        </>
      )}
    </AuthScreen>
  );
}
