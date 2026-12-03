import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { useTheme } from '@/hooks/use-theme';
import { getFollowingSummary } from '@/lib/deck';

type Props = {
  /** Look again for posts. */
  onReload: () => void;
  /** Open People you might like. */
  /** Opens People you might like. Left out for under-18s, who get no people suggestions. */
  onFindPeople?: () => void;
};

/**
 * The Following tab's empty state. Reads `get_following_summary` to pick between three
 * genuinely different situations:
 *   A. You follow nobody          → find people (search + inline suggestions).
 *   B. You follow people, but none has posted → distinct message, still offer discovery.
 *   C. You've swiped everything    → "all caught up", nudge toward Home.
 * A and B both point to People you might like (components/deck/people-to-follow); only the
 * headline differs. The feed opens that list by itself when it's empty, so this shows after
 * Done with nothing to show yet.
 */
export function FollowingEmpty({ onReload, onFindPeople }: Props) {
  const theme = useTheme();
  const router = useRouter();

  const [followingCount, setFollowingCount] = useState<number | null>(null);
  const [postableCount, setPostableCount] = useState<number>(0);
  const [summaryError, setSummaryError] = useState(false);

  const loadSummary = useCallback(async () => {
    setSummaryError(false);
    try {
      const s = await getFollowingSummary();
      setFollowingCount(s.following_count);
      setPostableCount(s.postable_count);
    } catch {
      setSummaryError(true);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadSummary();
  }, [loadSummary]);

  if (summaryError) {
    return (
      <View style={styles.centered}>
        <Ionicons name="cloud-offline-outline" size={44} color={theme.textSecondary} />
        <ThemedText type="subtitle" style={styles.center}>
          Couldn&apos;t load your following feed
        </ThemedText>
        <Button title="Retry" onPress={loadSummary} />
      </View>
    );
  }

  if (followingCount === null) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={theme.textSecondary} />
      </View>
    );
  }

  // C. Caught up — they follow people who have postable content, just nothing unseen left.
  if (followingCount > 0 && postableCount > 0) {
    return (
      <View style={styles.centered}>
        <Ionicons name="checkmark-done-outline" size={44} color={theme.textSecondary} />
        <ThemedText type="subtitle" style={styles.center}>
          You&apos;re all caught up
        </ThemedText>
        <ThemedText type="default" themeColor="textSecondary" style={styles.center}>
          You&apos;ve seen everything the people you follow have posted. Head to Home to discover
          something new.
        </ThemedText>
        <Button title="Go to Home" onPress={() => router.navigate('/')} />
        <Button title="Check again" variant="secondary" onPress={onReload} />
      </View>
    );
  }

  // A. Follow nobody  |  B. Follow people, none has posted — both point to People you might like.
  const isNobody = followingCount === 0;
  return (
    <View style={styles.centered}>
      <Ionicons name="people-outline" size={44} color={theme.textSecondary} />
      <ThemedText type="subtitle" style={styles.center}>
        {isNobody ? 'Find people to follow' : 'Nobody you follow has posted yet'}
      </ThemedText>
      <ThemedText type="default" themeColor="textSecondary" style={styles.center}>
        {isNobody
          ? 'Your Following feed fills up with posts from people you follow.'
          : 'The accounts you follow haven’t shared anything yet. Follow a few more people, or check Home in the meantime.'}
      </ThemedText>
      {onFindPeople ? <Button title="Find people" onPress={onFindPeople} style={styles.stretch} /> : null}
      <Button
        title="Search for people"
        variant={onFindPeople ? 'secondary' : 'primary'}
        onPress={() => router.navigate('/discover')}
        style={styles.stretch}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32 },
  center: { textAlign: 'center' },
  stretch: { alignSelf: 'stretch' },
});
