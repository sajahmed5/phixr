import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ActionMenu } from '@/components/ui/action-menu';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { useTheme } from '@/hooks/use-theme';
import { confirm } from '@/lib/confirm';
import {
  addDocument,
  getProofs,
  MAX_PROOF_FILES,
  proofError,
  removeProof,
  type Proof,
  type ProofSubject,
} from '@/lib/proof';
import { formatRelative } from '@/lib/relative-time';

const DOC_TYPES: Record<Exclude<ProofSubject, 'person'>, string[]> = {
  company: ['Company registration', 'Licence or certificate', 'Bank letter or bill', 'Something else'],
  // No "photo inside": a customer or a worker could take one. The walkthrough video does that job.
  claim: ['Bill or lease for this place', 'Business rates bill', 'Licence or certificate', 'Something else'],
  place: ['Bill or lease for this place', 'Business rates bill', 'Licence or certificate', 'Something else'],
};

/** Add, see and remove proof. Only the Phixr team can ever open it. */
export function ProofPanel({
  subject,
  subjectId,
  name,
  onChange,
}: {
  subject: ProofSubject;
  subjectId: string | null;
  name: string;
  onChange?: (proofs: Proof[]) => void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const [proofs, setProofs] = useState<Proof[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Two menus in a row: what it shows, then camera or library.
  const [menu, setMenu] = useState(false);
  const [docType, setDocType] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const all = await getProofs(subject, subjectId);
      setProofs(all);
      onChange?.(all);
    } catch {
      setProofs((p) => p ?? []);
    }
  }, [subject, subjectId, onChange]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const send = async (docType: string, from: 'camera' | 'library') => {
    const perm =
      from === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setError(from === 'camera' ? 'Allow the camera in your phone’s settings.' : 'Allow photos in your phone’s settings.');
      return;
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.9 };
    const res = await (from === 'camera' ? ImagePicker.launchCameraAsync(opts) : ImagePicker.launchImageLibraryAsync(opts));
    if (res.canceled || !res.assets?.length) return;
    setBusy(true);
    setError(null);
    try {
      await addDocument(subject, subjectId, docType, res.assets[0].uri);
      await load();
    } catch (e) {
      setError(proofError(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: Proof) => {
    if (!(await confirm('Remove this?', 'It’s deleted and the Phixr team won’t use it.', 'Remove'))) return;
    try {
      await removeProof(p.id);
    } catch (e) {
      setError(proofError(e));
    }
    await load();
  };

  const full = (proofs?.length ?? 0) >= MAX_PROOF_FILES;
  // A place is only approved on a walkthrough video (20261202090000); a bill helps.
  const atPlace = subject === 'claim' || subject === 'place';
  const hasVideo = (proofs ?? []).some((p) => p.kind === 'video');
  // Only a bill or lease ticks the bill line: a licence or anything else is listed, but isn't one.
  const hasBill = (proofs ?? []).some(
    (p) => p.kind === 'document' && (p.doc_type === 'Bill or lease for this place' || p.doc_type === 'Business rates bill'),
  );
  return (
    <View style={styles.wrap}>
      {atPlace && proofs !== null ? (
        <View style={[styles.need, { borderColor: theme.border }]}>
          <ThemedText type="smallBold">
            {hasVideo ? '✓ Walkthrough video sent' : 'Walkthrough video · needed'}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {hasVideo
              ? 'The Phixr team will watch it.'
              : 'Up to 3 minutes, recorded here: say the numbers to the selfie camera, then the camera turns round for outside and somewhere only staff can go.'}
          </ThemedText>
          <ThemedText type="smallBold" style={styles.needNext}>
            {hasBill ? '✓ Bill or lease sent' : 'Bill or lease · optional, but it helps'}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {hasBill
              ? 'Thanks.'
              : 'A utility bill, business rates bill or lease in your business name at this address.'}
          </ThemedText>
        </View>
      ) : null}
      {proofs === null ? <ActivityIndicator color={theme.textSecondary} /> : null}
      {(proofs ?? []).map((p) => (
        <View key={p.id} style={[styles.row, { borderColor: theme.border }]}>
          <Ionicons
            name={p.kind === 'video' ? 'videocam-outline' : 'document-text-outline'}
            size={20}
            color={theme.textSecondary}
          />
          <View style={styles.text}>
            <ThemedText type="smallBold">
              {p.kind === 'video' ? (atPlace ? 'Walkthrough video' : 'Live video') : (p.doc_type ?? 'Photo')}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Added {formatRelative(p.created_at)}
            </ThemedText>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Remove" hitSlop={10} onPress={() => void remove(p)}>
            <Ionicons name="close-circle" size={22} color={theme.textSecondary} />
          </Pressable>
        </View>
      ))}
      {error ? <FormMessage tone="error">{error}</FormMessage> : null}
      <Button
        title={atPlace ? 'Record the walkthrough video' : 'Record a live video'}
        variant="outline"
        disabled={full || busy}
        onPress={() =>
          router.push({
            pathname: '/proof/record',
            params: { subject, name, ...(subjectId ? { id: subjectId } : {}) },
          })
        }
      />
      {subject !== 'person' ? (
        <Button title="Add a photo of a document" variant="outline" loading={busy} disabled={full} onPress={() => setMenu(true)} />
      ) : null}
      <ThemedText type="small" themeColor="textSecondary">
        Only the Phixr team can see this. It&apos;s deleted 30 days after we decide, or 90 if the decision is
        disputed. Don&apos;t send ID or bank cards, and cover account numbers.
      </ThemedText>
      <ActionMenu
        visible={menu}
        title="What does the photo show?"
        options={(subject === 'person' ? [] : DOC_TYPES[subject]).map((t) => ({
          label: t,
          onPress: () => {
            setError(null);
            setDocType(t);
          },
        }))}
        onClose={() => setMenu(false)}
      />
      <ActionMenu
        visible={docType !== null}
        title={docType ?? ''}
        options={
          docType
            ? [
                { label: 'Take a photo', onPress: () => void send(docType, 'camera') },
                { label: 'Choose a photo', onPress: () => void send(docType, 'library') },
              ]
            : []
        }
        onClose={() => setDocType(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  need: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 2 },
  needNext: { marginTop: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
  },
  text: { flex: 1, gap: 1 },
});
