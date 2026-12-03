import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { FormMessage } from '@/components/ui/form-message';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import {
  approvalError,
  getParentRequest,
  RELATIONS,
  respondParentRequest,
  type ParentRequest,
  type Relation,
} from '@/lib/parent-approval';

/**
 * A parent with a Phixr account answers their child's request to make their account
 * public (opened from the alert).
 */
export default function ParentRequestScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const theme = useTheme();
  const [req, setReq] = useState<ParentRequest | null | undefined>(undefined);
  const [relation, setRelation] = useState<Relation | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    setReq(await getParentRequest(id).catch(() => null));
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount data-loader
    void load();
  }, [load]);

  async function answer(approve: boolean) {
    if (busy || !req) return;
    setError(null);
    if (approve && !relation) return setError('Choose how you’re related.');
    if (approve && !confirmed) return setError('Tick the box to confirm you’re their parent or guardian.');
    setBusy(true);
    try {
      const r = await respondParentRequest(req.id, approve, relation, confirmed);
      setDone(
        r === 'approved'
          ? req.purpose === 'join'
            ? `Done. @${req.child_handle}’s account is active, private by default. You can pause or delete it any time in Settings → Teen accounts you approved.`
            : `Done. @${req.child_handle}’s account is now public. You can withdraw this any time in Settings → Teen accounts you approved.`
          : r === 'declined'
            ? req.purpose === 'join'
              ? 'Done. Their account stays hidden. We’ve let them know.'
              : 'Done. Their account stays private. We’ve let them know.'
            : 'This request has already been answered or has expired.',
      );
    } catch (e) {
      setError(approvalError(e, 'Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Parent approval' }} />
      <ScrollView contentContainerStyle={styles.content}>
        {req === undefined ? (
          <ActivityIndicator color={theme.textSecondary} />
        ) : req === null ? (
          <FormMessage tone="info">This request isn’t available any more.</FormMessage>
        ) : (
          <>
            <View style={styles.child}>
              <Avatar uri={req.child_avatar_url} name={req.child_name} size={64} />
              <ThemedText type="subtitle" style={styles.center}>
                {`${req.child_name} (@${req.child_handle}) wants ${req.purpose === 'join' ? 'a Phixr account' : 'a public account'}`}
              </ThemedText>
            </View>
            {done ? (
              <>
                <FormMessage tone="success">{done}</FormMessage>
                <Button title="Close" variant="secondary" onPress={() => router.back()} />
              </>
            ) : req.status !== 'pending' || req.expired ? (
              <FormMessage tone="info">
                {req.expired ? 'This request has expired.' : 'This request has already been answered.'}
              </FormMessage>
            ) : (
              <>
                <ThemedText themeColor="textSecondary">
                  {req.purpose === 'join'
                    ? 'Where your child lives, a parent or guardian needs to agree before they can use Phixr. Until you do, their account is hidden. Teen accounts start private, and adults can’t message them. You can pause or delete their account at any time.'
                    : 'Where your child lives, accounts at their age stay private unless a parent or guardian agrees. If you allow it, people who don’t follow them will be able to see their posts. Adults still can’t message them. You can withdraw this at any time.'}
                </ThemedText>
                <ThemedText type="smallBold">How are you related?</ThemedText>
                <View style={styles.chips}>
                  {RELATIONS.map((r) => (
                    <Chip key={r.value} label={r.label} selected={relation === r.value} onPress={() => setRelation(r.value)} />
                  ))}
                </View>
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: confirmed }}
                  onPress={() => setConfirmed((c) => !c)}
                  style={styles.tick}>
                  <Ionicons name={confirmed ? 'checkbox' : 'square-outline'} size={22} color={confirmed ? BRAND.accent : theme.text} />
                  <ThemedText style={styles.tickText}>
                    {`I’m ${req.child_name}’s parent or legal guardian.${req.purpose === 'join' ? ' I agree to them having a Phixr account.' : ''}`}
                  </ThemedText>
                </Pressable>
                {error ? <FormMessage tone="error">{error}</FormMessage> : null}
                <Button title="Allow" onPress={() => answer(true)} loading={busy} />
                <Button title="Don’t allow" variant="secondary" onPress={() => answer(false)} disabled={busy} />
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
  child: { alignItems: 'center', gap: 10 },
  center: { textAlign: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tick: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  tickText: { flex: 1 },
});
