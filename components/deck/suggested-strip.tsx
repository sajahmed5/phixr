import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { fetchPeopleToFollow, setFollow } from '@/lib/people-to-follow';
import type { SuggestedAccount } from '@/types';

const STRIP_SIZE = 6;

/**
 * A small "Suggested for you" row inside the Following feed. "See all" opens the full
 * People you might like list. Fresh suggestions each time the tab comes back; hidden when
 * there's nobody to suggest.
 */
export function SuggestedStrip({ onSeeAll }: { onSeeAll: () => void }) {
  const theme = useTheme();
  const router = useRouter();
  const { user } = useAuth();
  const uid = user?.id;
  const [people, setPeople] = useState<SuggestedAccount[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!uid) return;
      void fetchPeopleToFollow([], STRIP_SIZE)
        .then(setPeople)
        .catch(() => {});
    }, [uid]),
  );

  const toggle = async (p: SuggestedAccount) => {
    if (!uid || busy) return;
    setBusy(p.id);
    try {
      const status = await setFollow(uid, p);
      setPeople((prev) => prev.map((x) => (x.id === p.id ? { ...x, follow_status: status } : x)));
    } catch {
      /* leave it as it was */
    } finally {
      setBusy(null);
    }
  };

  if (people.length === 0) return null;

  return (
    <View style={[styles.wrap, { borderColor: theme.border }]}>
      <View style={styles.top}>
        <ThemedText type="smallBold">Suggested for you</ThemedText>
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onSeeAll}>
          <ThemedText type="small" style={{ color: BRAND.accent, fontWeight: '700' }}>
            See all
          </ThemedText>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {people.map((p) => {
          const following = p.follow_status !== null;
          return (
            <View key={p.id} style={[styles.person, { borderColor: theme.border }]}>
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`Open ${p.display_name}'s profile`}
                onPress={() => router.push({ pathname: '/u/[handle]', params: { handle: p.handle } })}
                style={styles.who}>
                <Avatar uri={p.avatar_url} name={p.display_name} size={52} />
                <ThemedText type="smallBold" numberOfLines={1}>
                  {p.display_name}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                  @{p.handle}
                </ThemedText>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${following ? 'Following' : 'Follow'} ${p.handle}`}
                disabled={busy === p.id}
                onPress={() => void toggle(p)}
                style={[
                  styles.follow,
                  following
                    ? { backgroundColor: theme.backgroundElement, borderColor: theme.border }
                    : { backgroundColor: BRAND.accent, borderColor: BRAND.accent },
                ]}>
                <ThemedText
                  type="small"
                  style={{ color: following ? theme.text : BRAND.onAccent, fontWeight: '700' }}>
                  {p.follow_status === 'pending' ? 'Requested' : following ? 'Following' : 'Follow'}
                </ThemedText>
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderTopWidth: 1, borderBottomWidth: 1, paddingVertical: 12, gap: 10, marginVertical: 8 },
  top: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 14 },
  row: { gap: 10, paddingHorizontal: 14 },
  person: { width: 132, borderWidth: 1, borderRadius: 14, padding: 10, gap: 8, alignItems: 'center' },
  who: { alignItems: 'center', gap: 4, alignSelf: 'stretch' },
  follow: { borderWidth: 1, borderRadius: 999, paddingVertical: 6, alignSelf: 'stretch', alignItems: 'center' },
});
