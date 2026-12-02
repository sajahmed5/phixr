import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { useTheme } from '@/hooks/use-theme';
import { confirm, notify } from '@/lib/confirm';
import { getMyTeenApprovals, withdrawTeenApproval, type TeenApproval } from '@/lib/parent-approval';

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
    const ok = await confirm(
      'Withdraw approval?',
      `@${r.child_handle}’s account will go back to private, and we’ll let them know.`,
      'Withdraw',
    );
    if (!ok) return;
    try {
      await withdrawTeenApproval(r.id);
      await load();
    } catch {
      notify('Couldn’t withdraw', 'Something went wrong. Try again.');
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
              <Button title="Withdraw" variant="secondary" onPress={() => withdraw(item)} />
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
