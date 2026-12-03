import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';

import { SuggestedAccountCard } from '@/components/suggested-account-card';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { BRAND, TAB_BAR_CLEARANCE } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useHideOthersLikeCounts } from '@/lib/wellbeing';
import { useAuth } from '@/lib/auth-context';
import {
  appendPage,
  countFollowed,
  fetchPeopleToFollow,
  fetchThumbnailsWithLikes,
  type ThumbWithLikes,
  myFollowStatuses,
  PEOPLE_PAGE,
  setFollow,
} from '@/lib/people-to-follow';
import type { SuggestedAccount } from '@/types';

type Props = {
  /** 'start': the feed was empty, so this is where you begin. 'more': you asked for it. */
  mode: 'start' | 'more';
  /** Leave the list and show the feed. */
  onDone: () => void;
};

/**
 * "People you might like" on the Following page. Ten at a time, the next ten loading by
 * themselves as you near the bottom, and it keeps going until there's nobody left.
 * Following someone here (or on their profile) doesn't swap the page to your feed: you can
 * follow as many as you like, then tap Done, or leave the tab and come back.
 */
export function PeopleToFollow({ mode, onDone }: Props) {
  const theme = useTheme();
  const router = useRouter();
  const { user } = useAuth();
  const uid = user?.id;

  const [accounts, setAccounts] = useState<SuggestedAccount[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, ThumbWithLikes[]>>({});
  // Like counts on the pictures, unless you hide other people's counts (Saj, 3 December).
  const hideCounts = useHideOthersLikeCounts();
  const [loading, setLoading] = useState(false);
  const [atEnd, setAtEnd] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const shown = useRef<SuggestedAccount[]>([]);
  const busy = useRef(false);

  const loadMore = useCallback(async () => {
    if (!uid || busy.current) return;
    busy.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const page = await fetchPeopleToFollow(shown.current.map((a) => a.id));
      const next = appendPage(shown.current, page);
      shown.current = next;
      setAccounts(next);
      if (page.length < PEOPLE_PAGE) setAtEnd(true);
      const more = await fetchThumbnailsWithLikes(page.map((a) => a.id)).catch(() => ({}));
      setThumbs((prev) => ({ ...prev, ...more }));
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    void loadMore();
  }, [loadMore]);

  // Back from someone's profile: show any follow made there.
  useFocusEffect(
    useCallback(() => {
      if (!uid || shown.current.length === 0) return;
      void myFollowStatuses(
        uid,
        shown.current.map((a) => a.id),
      )
        .then((st) => {
          const next = shown.current.map((a) => ({ ...a, follow_status: st[a.id] ?? null }));
          shown.current = next;
          setAccounts(next);
        })
        .catch(() => {});
    }, [uid]),
  );

  const toggleFollow = useCallback(
    async (account: SuggestedAccount) => {
      if (!uid) return;
      setActionError(null);
      const show = (status: SuggestedAccount['follow_status']) => {
        const next = shown.current.map((a) => (a.id === account.id ? { ...a, follow_status: status } : a));
        shown.current = next;
        setAccounts(next);
      };
      show(account.follow_status !== null ? null : account.is_private ? 'pending' : 'accepted');
      setBusyIds((prev) => new Set(prev).add(account.id));
      try {
        show(await setFollow(uid, account));
      } catch {
        show(account.follow_status);
        setActionError('Couldn’t update that follow. Try again.');
      } finally {
        setBusyIds((prev) => {
          const next = new Set(prev);
          next.delete(account.id);
          return next;
        });
      }
    },
    [uid],
  );

  const followed = countFollowed(accounts);
  // With nobody to suggest (often the case for under-18s), Done is the way out (report 125).
  const showDone = mode === 'more' || followed > 0 || (atEnd && accounts.length === 0);

  const header = (
    <View style={styles.header}>
      <Ionicons name="people-outline" size={40} color={theme.textSecondary} />
      <ThemedText type="subtitle" style={styles.center}>
        {mode === 'start' ? 'Find people to follow' : 'People you might like'}
      </ThemedText>
      <ThemedText type="default" themeColor="textSecondary" style={styles.center}>
        {mode === 'start'
          ? 'Your Following feed fills up with posts from people you follow. Follow as many as you like below.'
          : 'Follow as many as you like, then tap Done to see your feed.'}
      </ThemedText>
      <Button
        title="Search for people"
        variant="secondary"
        onPress={() => router.navigate('/discover')}
        style={styles.stretch}
      />
      {actionError ? <FormMessage tone="error">{actionError}</FormMessage> : null}
    </View>
  );

  const footer = loading ? (
    <ActivityIndicator style={styles.footer} color={theme.textSecondary} />
  ) : failed ? (
    <View style={styles.footer}>
      <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
        Couldn’t load more people.
      </ThemedText>
      <Button title="Try again" variant="secondary" onPress={() => void loadMore()} />
    </View>
  ) : atEnd ? (
    <View style={styles.footer}>
      <Ionicons name="checkmark-circle-outline" size={28} color={theme.textSecondary} />
      <ThemedText type="smallBold" themeColor="textSecondary" style={styles.center}>
        {accounts.length > 0 ? 'That’s everyone for now' : 'No suggestions yet. Try searching for someone.'}
      </ThemedText>
    </View>
  ) : null;

  return (
    <View style={styles.fill}>
      <FlatList
        data={accounts}
        keyExtractor={(a) => a.id}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        contentContainerStyle={[styles.list, { paddingBottom: TAB_BAR_CLEARANCE + (showDone ? 72 : 0) }]}
        onEndReached={() => {
          if (!atEnd && !failed) void loadMore();
        }}
        onEndReachedThreshold={0.6}
        renderItem={({ item }) => (
          <SuggestedAccountCard
            account={item}
            thumbnails={(thumbs[item.id] ?? []).map((t) => t.uri)}
            likes={(thumbs[item.id] ?? []).map((t) => t.likes)}
            hideCounts={hideCounts}
            busy={busyIds.has(item.id)}
            onToggleFollow={() => void toggleFollow(item)}
            onOpen={() => router.push({ pathname: '/u/[handle]', params: { handle: item.handle } })}
          />
        )}
      />
      {showDone ? (
        <View style={[styles.doneBar, { bottom: TAB_BAR_CLEARANCE - 8 }]} pointerEvents="box-none">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={followed > 0 ? `Done, show my feed. ${followed} followed` : 'Done, show my feed'}
            onPress={onDone}
            style={({ pressed }) => [styles.done, { opacity: pressed ? 0.85 : 1 }]}>
            <ThemedText type="smallBold" style={{ color: BRAND.onAccent }}>
              {followed > 0 ? `Done · show my feed (${followed})` : 'Done · show my feed'}
            </ThemedText>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { padding: 20, gap: 12 },
  header: { alignItems: 'center', gap: 12, paddingTop: 12, paddingBottom: 8 },
  center: { textAlign: 'center' },
  stretch: { alignSelf: 'stretch' },
  footer: { alignItems: 'center', gap: 10, paddingVertical: 24 },
  doneBar: { position: 'absolute', left: 20, right: 20 },
  done: {
    backgroundColor: BRAND.accent,
    borderRadius: 999,
    paddingVertical: 14,
    alignItems: 'center',
  },
});
