import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useTheme } from '@/hooks/use-theme';
import { getExploreInterests, saveMyInterests, searchTags, trendingTags } from '@/lib/search';

const MAX = 12;
const label = (n: string) => n.replace(/^\w/, (c) => c.toUpperCase());

/** Report 113: choose and order your own interest circles on Search. */
export default function InterestsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [suggested, setSuggested] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ q: string; names: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getExploreInterests(MAX)
      .then((rows) => alive && setChosen(rows.map((r) => r.name)))
      .catch(() => {
        // Never an empty list to save over: try again instead.
        if (alive) setFailed(true);
      });
    trendingTags(20)
      .then((rows) => alive && setSuggested(rows.map((r) => r.name)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [attempt]);

  const q = query.trim().toLowerCase();
  useEffect(() => {
    if (!q) return;
    let alive = true;
    const t = setTimeout(() => {
      searchTags(q, 12)
        .then((rows) => alive && setFound({ q, names: rows.map((r) => r.name) }))
        .catch(() => alive && setFound({ q, names: [] }));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  if (chosen === null) {
    return (
      <AuthScreen title="Your interests" onBack={() => router.back()}>
        <Stack.Screen options={{ headerShown: false }} />
        {failed ? (
          <>
            <FormMessage tone="error">Couldn’t load your interests. Check your connection.</FormMessage>
            <Button
              title="Try again"
              onPress={() => {
                setFailed(false);
                setAttempt((n) => n + 1);
              }}
            />
          </>
        ) : (
          <ActivityIndicator color={theme.textSecondary} />
        )}
      </AuthScreen>
    );
  }

  const add = (n: string) => {
    if (chosen.length >= MAX) return setError(`You can have up to ${MAX}. Remove one first.`);
    setError(null);
    setChosen([...chosen, n]);
    setQuery('');
  };
  const move = (i: number, by: number) => {
    const next = [...chosen];
    const [n] = next.splice(i, 1);
    next.splice(i + by, 0, n);
    setChosen(next);
  };

  const save = async (names: string[] | null) => {
    setBusy(true);
    setError(null);
    try {
      await saveMyInterests(names);
      router.back();
    } catch {
      setError('Couldn’t save. Check your connection and try again.');
      setBusy(false);
    }
  };

  const options = (q ? (found?.q === q ? found.names : []) : suggested).filter((n) => !chosen.includes(n))
    .slice(0, q ? 12 : 6);

  return (
    <AuthScreen
      title="Your interests"
      subtitle="These are the circles at the top of Search."
      onBack={() => router.back()}
      footer={
        <>
          {error ? <FormMessage tone="error">{error}</FormMessage> : null}
          <Button title="Save" loading={busy} disabled={chosen.length === 0} onPress={() => void save(chosen)} />
          <Button title="Use Phixr’s list" variant="secondary" disabled={busy} onPress={() => void save(null)} />
        </>
      }>
      <Stack.Screen options={{ headerShown: false }} />
      <TextField
        label="Add an interest"
        placeholder="e.g. football"
        value={query}
        onChangeText={setQuery}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={50}
      />
      <View style={styles.chips}>
        {options.map((n) => (
          <Chip key={n} label={label(n)} leadingIcon="add" onPress={() => add(n)} />
        ))}
      </View>
      {q && found?.q === q && options.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          {chosen.includes(q) ? 'You already have that one.' : 'Nobody has used that tag yet.'}
        </ThemedText>
      ) : null}
      <View style={styles.list}>
        {chosen.map((n, i) => (
          <View key={n} style={[styles.row, { borderColor: theme.border }]}>
            <ThemedText type="default" style={styles.name} numberOfLines={1}>
              {label(n)}
            </ThemedText>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Move ${n} up`}
              hitSlop={8}
              disabled={i === 0}
              onPress={() => move(i, -1)}>
              <Ionicons name="chevron-up" size={22} color={i === 0 ? theme.border : theme.text} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Move ${n} down`}
              hitSlop={8}
              disabled={i === chosen.length - 1}
              onPress={() => move(i, 1)}>
              <Ionicons name="chevron-down" size={22} color={i === chosen.length - 1 ? theme.border : theme.text} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${n}`}
              hitSlop={8}
              onPress={() => setChosen(chosen.filter((x) => x !== n))}>
              <Ionicons name="close-circle" size={22} color={theme.textSecondary} />
            </Pressable>
          </View>
        ))}
      </View>
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  list: { gap: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  name: { flex: 1 },
});
