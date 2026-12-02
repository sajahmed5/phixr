import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { useTheme } from '@/hooks/use-theme';
import { confirm, notify } from '@/lib/confirm';
import { deleteChildAccount, getMyTeenApprovals, withdrawTeenApproval, type TeenApproval } from '@/lib/parent-approval';

/** Settings → Teen accounts you approved: a parent can withdraw an approval at any time. */
export default function TeenApprovalsScreen() {
  const theme = useTheme();
  const [rows, setRows] = useState<TeenApproval[] | null>(null);

  const load = useCallback(async () => {
    setRows(await getMyTeenApprovals().catch(() => []));
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount data-loader
    void load();
  }, [load]);

  async function withdraw(r: TeenApproval) {
    const join = r.purpose === 'join';
    const ok = await confirm(
      join ? 'Pause their account?' : 'Withdraw approval?',
      join
        ? `Nobody will be able to see @${r.child_handle}’s account until a parent agrees again. We’ll let them know.`
        : `@${r.child_handle}’s account will go back to private, and we’ll let them know.`,
      join ? 'Pause' : 'Withdraw',
    );
    if (!ok) return;
    try {
      await withdrawTeenApproval(r.id);
      await load();
    } catch {
      notify('Couldn’t withdraw', 'Something went wrong. Try again.');
    }
  }

  async function remove(r: TeenApproval) {
    const ok = await confirm(
      'Delete their account?',
      `@${r.child_handle}’s account and everything in it will be deleted. This can’t be undone.`,
      'Delete',
    );
    if (!ok) return;
    try {
      await deleteChildAccount(r.id);
      await load();
    } catch {
      notify('Couldn’t delete', 'Something went wrong. Try again.');
    }
  }

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Teen accounts you approved' }} />
      {rows === null ? (
        <ActivityIndicator color={theme.textSecondary} style={styles.loading} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          contentContainerStyle={styles.content}
          ListEmptyComponent={
            <ThemedText themeColor="textSecondary">You haven’t approved any teen accounts.</ThemedText>
          }
          renderItem={({ item }) => (
            <View style={[styles.row, { borderColor: theme.border }]}>
              <Avatar uri={item.child_avatar_url} name={item.child_name} size={40} />
              <View style={styles.who}>
                <ThemedText type="smallBold">{item.child_name}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">{`@${item.child_handle}`}</ThemedText>
              </View>
              {item.status === 'withdrawn' ? (
                <ThemedText type="small" themeColor="textSecondary">
                  Paused
                </ThemedText>
              ) : (
                <Button title={item.purpose === 'join' ? 'Pause' : 'Withdraw'} variant="secondary" onPress={() => withdraw(item)} />
              )}
              {item.purpose === 'join' ? (
                <Button title="Delete" variant="secondary" onPress={() => remove(item)} />
              ) : null}
            </View>
          )}
        />
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  loading: { marginTop: 40 },
  content: { padding: 20, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  who: { flex: 1 },
});
