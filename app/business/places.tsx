import { Ionicons } from '@expo/vector-icons';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { BusinessOnly } from '@/components/business-only';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import {
  confirmHere,
  getMyPlaces,
  KIND_LINE,
  markOpen,
  PLACE_STATUS,
  placeError,
  reclaim,
  removePlace,
  type BusinessPlace,
} from '@/lib/business-places';
import { confirm, notify } from '@/lib/confirm';
import { getFreshCoords } from '@/lib/location';
import { useRefresh } from '@/lib/use-refresh';

/** Your places: every branch, office or shop, each with its own approval. */
export default function BusinessPlacesScreen() {
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: 'Your places' }} />
      <BusinessOnly feature="Places">
        <Places />
      </BusinessOnly>
    </>
  );
}

function Places() {
  const theme = useTheme();
  const router = useRouter();
  const [places, setPlaces] = useState<BusinessPlace[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setPlaces(await getMyPlaces());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  const refresh = useRefresh(load);

  const act = async (run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      notify('Couldn’t do that', placeError(e));
    }
    await load();
  };

  const remove = async (p: BusinessPlace) => {
    const ok = await confirm(
      `Remove ${p.name}?`,
      p.status === 'approved'
        ? p.kind
          ? 'It comes off the map, unless people have posted photos there.'
          : 'You’ll no longer show as its business.'
        : 'Your request is cancelled.',
      'Remove',
    );
    if (ok) await act(() => removePlace(p));
  };

  const [checking, setChecking] = useState<string | null>(null);
  const here = async (p: BusinessPlace) => {
    if (checking) return;
    const ok = await confirm(
      `Are you at ${p.name}?`,
      'We’ll use your phone’s location once to see that you’re there. Only the Phixr team is told, and your position isn’t kept.',
      'I’m here now',
      false,
    );
    if (!ok) return;
    setChecking(p.id);
    try {
      const at = await getFreshCoords();
      if (!at) notify('Couldn’t get your location', 'Turn on location for Phixr in your phone’s settings, then try again.');
      else if (await confirmHere(p, at)) notify('Thanks', 'We’ve noted that you’re there.');
      else notify('You don’t seem to be there', 'Try again when you’re at the address, or add proof instead.');
    } catch (e) {
      notify('Couldn’t do that', placeError(e));
    } finally {
      setChecking(null);
    }
    await load();
  };

  if (places === null) {
    return (
      <ThemedView style={styles.center}>
        {failed ? (
          <>
            <ThemedText type="small" themeColor="textSecondary">
              Couldn&apos;t load your places.
            </ThemedText>
            <Button title="Try again" variant="secondary" onPress={() => void load()} />
          </>
        ) : (
          <ActivityIndicator color={theme.textSecondary} />
        )}
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.fill}>
      <FlatList
        data={places}
        keyExtractor={(p) => `${p.source}:${p.id}`}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl {...refresh} />}
        ListHeaderComponent={
          <View style={styles.header}>
            <ThemedText type="small" themeColor="textSecondary">
              Each place is checked on its own. Nothing shows publicly until it&apos;s approved.
            </ThemedText>
            <Button title="Add a place" onPress={() => router.push('/business/find-place')} />
          </View>
        }
        ListEmptyComponent={
          <ThemedText type="small" themeColor="textSecondary" style={styles.empty}>
            No places yet. If you work from home or only go to customers, you don&apos;t need one.
          </ThemedText>
        }
        renderItem={({ item: p }) => {
          const good = p.status === 'approved';
          const kindLine = p.kind ? KIND_LINE[p.kind] : null;
          return (
            <View style={[styles.card, { borderColor: theme.border }]}>
              <ThemedText type="smallBold">{p.name}</ThemedText>
              {p.address ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {p.address}
                </ThemedText>
              ) : null}
              <View style={styles.status}>
                <Ionicons
                  name={
                    good
                      ? 'checkmark-circle'
                      : p.status === 'waiting'
                        ? 'time-outline'
                        : 'alert-circle-outline'
                  }
                  size={18}
                  color={p.status === 'rejected' ? theme.danger : good ? BRAND.accent : theme.textSecondary}
                />
                <ThemedText type="small">
                  {PLACE_STATUS[p.status]}
                  {kindLine ? ` · ${kindLine}` : ''}
                </ThemedText>
              </View>
              {p.here_at && !good ? (
                <View style={styles.status}>
                  <Ionicons name="location" size={18} color={BRAND.accent} />
                  <ThemedText type="small">You confirmed being there</ThemedText>
                </View>
              ) : null}
              {p.reason && !good ? (
                <ThemedText type="small" themeColor="textSecondary">
                  From the Phixr team: {p.reason}
                </ThemedText>
              ) : null}
              <View style={styles.actions}>
                {good ? (
                  <Action
                    label="See its page"
                    onPress={() => router.push({ pathname: '/place', params: { venue: p.id, label: p.name } })}
                  />
                ) : null}
                {good && p.kind === 'opening_soon' ? (
                  <Action label="It’s open now" onPress={() => void act(() => markOpen(p.id))} />
                ) : null}
                {(p.status === 'waiting' || p.status === 'more_info') && p.here_at === null && p.lat !== null ? (
                  <Action
                    label={checking === p.id ? 'Checking…' : 'I’m here now'}
                    onPress={() => void here(p)}
                  />
                ) : null}
                {p.status === 'waiting' || p.status === 'more_info' ? (
                  <Action
                    label="Add proof"
                    onPress={() =>
                      router.push({
                        pathname: '/business/proof',
                        params: { subject: p.source === 'claim' ? 'claim' : 'place', id: p.id, name: p.name },
                      })
                    }
                  />
                ) : null}
                {p.source === 'added' && !good ? (
                  <Action
                    label={p.status === 'waiting' ? 'Change' : 'Change and send again'}
                    onPress={() => router.push({ pathname: '/business/add-place', params: { id: p.id } })}
                  />
                ) : null}
                {p.source === 'claim' && p.status === 'rejected' ? (
                  <Action label="Ask again" onPress={() => void act(() => reclaim(p.id))} />
                ) : null}
                {p.source === 'claim' && p.status === 'more_info' ? (
                  <Action label="Send again" onPress={() => void act(() => reclaim(p.id))} />
                ) : null}
                <Action label="Remove" onPress={() => void remove(p)} />
              </View>
            </View>
          );
        }}
      />
    </ThemedView>
  );
}

function Action({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={6}>
      <ThemedText type="smallBold" style={{ color: BRAND.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  content: { padding: 20, gap: 12, paddingBottom: 48 },
  header: { gap: 12, marginBottom: 4 },
  empty: { textAlign: 'center', marginTop: 24 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: 14, gap: 4 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 18, marginTop: 8 },
});
