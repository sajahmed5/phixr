import { Stack, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';

import { BusinessOnly } from '@/components/business-only';
import { ProofPanel } from '@/components/proof/proof-panel';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';

/** Proof that a place is yours. */
export default function PlaceProofScreen() {
  const { subject, id, name } = useLocalSearchParams<{ subject?: string; id?: string; name?: string }>();
  const ok = (subject === 'claim' || subject === 'place') && !!id;
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: 'Proof' }} />
      <BusinessOnly feature="Places">
        <ThemedView style={styles.fill}>
          <ScrollView contentContainerStyle={styles.content}>
            <ThemedText type="subtitle">{name ?? 'Your place'}</ThemedText>
            <ThemedText type="default" themeColor="textSecondary">
              To approve a place we need a walkthrough video, recorded here: the street and your door, then
              somewhere only staff can go. A bill or lease in your business name helps too.
            </ThemedText>
            {ok ? (
              <ProofPanel subject={subject} subjectId={id} name={name ?? 'your place'} />
            ) : (
              <ThemedText type="small" themeColor="textSecondary">
                Open this from Your places.
              </ThemedText>
            )}
          </ScrollView>
        </ThemedView>
      </BusinessOnly>
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: 20, gap: 14, paddingBottom: 48 },
});
