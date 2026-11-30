import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, View } from 'react-native';
import MapView, { Marker } from 'react-native-maps';

import { BusinessOnly } from '@/components/business-only';
import { ThemedText } from '@/components/themed-text';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useIsBusiness } from '@/lib/account-type';
import {
  getMyPlaces,
  GROUP_OPTIONS,
  KIND_OPTIONS,
  placeError,
  savePlace,
  type CategoryGroup,
  type PlaceKind,
} from '@/lib/business-places';
import { notify } from '@/lib/confirm';
import { geocodePlaces } from '@/lib/search';

type Pin = { lat: number; lon: number };

/** "Add my place": one that isn't listed yet. Also changes one that isn't approved. */
export default function AddPlaceScreen() {
  const isBusiness = useIsBusiness();
  return (
    <>
      {/* The form has its own back button; a personal account needs the header's. */}
      <Stack.Screen options={{ headerShown: !isBusiness, title: 'Add my place' }} />
      <BusinessOnly feature="Places">
        <AddPlace />
      </BusinessOnly>
    </>
  );
}

function AddPlace() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; name?: string }>();
  const editing = typeof params.id === 'string' ? params.id : null;

  const [name, setName] = useState(typeof params.name === 'string' ? params.name : '');
  const [address, setAddress] = useState('');
  const [kind, setKind] = useState<PlaceKind | null>(null);
  const [group, setGroup] = useState<CategoryGroup>('other');
  const [notHome, setNotHome] = useState(false);
  const [pin, setPin] = useState<Pin | null>(null);
  const [finding, setFinding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!editing);
  const map = useRef<MapView>(null);

  useEffect(() => {
    if (!editing) return;
    let alive = true;
    getMyPlaces()
      .then((all) => {
        const p = all.find((x) => x.source === 'added' && x.id === editing);
        if (!alive) return;
        if (!p) {
          router.back();
          return;
        }
        setName(p.name);
        setAddress(p.address ?? '');
        setKind(p.kind);
        setGroup(p.category_group ?? 'other');
        if (p.lat != null && p.lon != null) setPin({ lat: p.lat, lon: p.lon });
        setLoading(false);
      })
      .catch((e) => {
        if (!alive) return;
        notify('Couldn’t open this place', placeError(e));
        router.back();
      });
    return () => {
      alive = false;
    };
  }, [editing, router]);

  const find = async () => {
    const a = address.trim();
    if (a.length < 5) {
      setError('Add the full address first.');
      return;
    }
    Keyboard.dismiss();
    setFinding(true);
    setError(null);
    try {
      const [hit] = await geocodePlaces(a);
      if (!hit) {
        setError('We couldn’t find that address. Add the town and postcode.');
        return;
      }
      const next = { lat: hit.lat, lon: hit.lon };
      setPin(next);
      map.current?.animateToRegion({
        latitude: next.lat,
        longitude: next.lon,
        latitudeDelta: 0.004,
        longitudeDelta: 0.004,
      });
    } catch {
      setError('Couldn’t look that up. Check your connection and try again.');
    } finally {
      setFinding(false);
    }
  };

  const problem = (): string | null => {
    if (!name.trim()) return 'Add the place’s name.';
    if (address.trim().length < 5) return 'Add the full address.';
    if (!pin) return 'Tap “Find on the map”, then check the pin.';
    if (!kind) return 'Choose what this place is.';
    if (!notHome) return 'Homes can’t be added. Tick the box if this isn’t one.';
    return null;
  };

  const send = async () => {
    if (busy) return;
    const p = problem();
    if (p || !pin || !kind) {
      setError(p);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await savePlace(editing, {
        name: name.trim(),
        address: address.trim(),
        lat: pin.lat,
        lon: pin.lon,
        kind,
        category_group: group,
        not_home: true,
      });
      notify('Sent for checking', 'Only you and the Phixr team can see it until it’s approved.');
      // Back to the list, past the search if that's where this came from.
      router.dismissTo('/business/places');
    } catch (e) {
      setError(placeError(e));
    } finally {
      setBusy(false);
    }
  };

  const change = <T,>(set: (v: T) => void) => (v: T) => {
    setError(null);
    set(v);
  };

  return (
    <AuthScreen
      title={editing ? 'Change this place' : 'Add my place'}
      subtitle="Only you and the Phixr team can see it until it’s approved."
      onBack={() => router.back()}
      footer={
        <>
          {error ? <FormMessage tone="error">{error}</FormMessage> : null}
          <Button title="Send for checking" onPress={send} loading={busy} disabled={loading} />
        </>
      }>
      {loading ? (
        <ActivityIndicator color={theme.textSecondary} />
      ) : (
        <>
          <TextField
            label="Name of this place"
            placeholder="e.g. Corner Café Salford"
            value={name}
            onChangeText={change(setName)}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={80}
          />
          <TextField
            label="Full address"
            placeholder="Street, town and postcode"
            value={address}
            onChangeText={change((v: string) => {
              setAddress(v);
              // A pin for a different address would be wrong.
              setPin(null);
            })}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={200}
          />
          <Button
            title={pin ? 'Find again' : 'Find on the map'}
            variant="outline"
            onPress={find}
            loading={finding}
          />
          {pin ? (
            <View style={styles.gap}>
              <View style={[styles.map, { borderColor: theme.border }]}>
                <MapView
                  ref={map}
                  style={StyleSheet.absoluteFill}
                  initialRegion={{
                    latitude: pin.lat,
                    longitude: pin.lon,
                    latitudeDelta: 0.004,
                    longitudeDelta: 0.004,
                  }}
                  rotateEnabled={false}
                  pitchEnabled={false}
                  toolbarEnabled={false}
                  onPress={(e) => {
                    const c = e.nativeEvent.coordinate;
                    setPin({ lat: c.latitude, lon: c.longitude });
                  }}>
                  <Marker
                    draggable
                    coordinate={{ latitude: pin.lat, longitude: pin.lon }}
                    onDragEnd={(e) => {
                      const c = e.nativeEvent.coordinate;
                      setPin({ lat: c.latitude, lon: c.longitude });
                    }}
                  />
                </MapView>
              </View>
              <ThemedText type="small" themeColor="textSecondary">
                Not quite right? Tap the map where the door is, or drag the pin.
              </ThemedText>
            </View>
          ) : null}

          <View style={styles.gap}>
            <ThemedText type="smallBold">What is it?</ThemedText>
            {KIND_OPTIONS.map((o) => {
              const on = kind === o.key;
              return (
                <Pressable
                  key={o.key}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => change(setKind)(o.key)}
                  style={[styles.option, { borderColor: on ? BRAND.accent : theme.border }]}>
                  <Ionicons
                    name={on ? 'radio-button-on' : 'radio-button-off'}
                    size={22}
                    color={on ? BRAND.accent : theme.textSecondary}
                  />
                  <View style={styles.optionText}>
                    <ThemedText type="smallBold">{o.label}</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      {o.hint}
                    </ThemedText>
                  </View>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.gap}>
            <ThemedText type="smallBold">Type of place</ThemedText>
            <View style={styles.chips}>
              {GROUP_OPTIONS.map((g) => (
                <Chip key={g.key} label={g.label} selected={group === g.key} onPress={() => setGroup(g.key)} />
              ))}
            </View>
          </View>

          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: notHome }}
            onPress={() => change(setNotHome)(!notHome)}
            style={[styles.option, { borderColor: notHome ? BRAND.accent : theme.border }]}>
            <Ionicons
              name={notHome ? 'checkbox' : 'square-outline'}
              size={24}
              color={notHome ? BRAND.accent : theme.textSecondary}
            />
            <View style={styles.optionText}>
              <ThemedText type="smallBold">This isn&apos;t anyone&apos;s home</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Homes never go on the map. If you work from home, you don&apos;t need a place.
              </ThemedText>
            </View>
          </Pressable>
        </>
      )}
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 8 },
  map: { height: 220, borderRadius: 14, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1.5,
    borderRadius: 14,
    padding: 14,
  },
  optionText: { flex: 1, gap: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
