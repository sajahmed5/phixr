import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { LocationPicker } from '@/components/compose/location-picker';
import { ThemedText } from '@/components/themed-text';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { confirm } from '@/lib/confirm';
import { coarseCell, getCurrentCoords, type NearbyPlace } from '@/lib/location';
import type { PlaceRef } from '@/lib/pending-place';

/** Picker results that are areas, not places (Google primary types). */
const AREA_TYPES = new Set([
  'locality', 'sublocality', 'political', 'country', 'postal_code', 'neighborhood', 'route',
  'street_address', 'premise', 'administrative_area_level_1', 'administrative_area_level_2',
  'administrative_area_level_3', 'colloquial_area',
]);

/** A shop, café, school… (has a provider id and isn't an area type). */
function isNamedPlace(p: NearbyPlace): boolean {
  return !!(p.provider && p.provider_place_id && !(p.category && AREA_TYPES.has(p.category)));
}

export type LocationValue = {
  attachLocation: boolean;
  locationCell: string | null;
  locationLabel: string | null;
  placeRef: PlaceRef | null;
};

/**
 * "Add location" for a post (Instagram-style). Tapping it uses the photo's GPS or the
 * device's position as the origin, then opens a searchable picker of nearby/queried places
 * (shop, restaurant, city, country). Only a coarse cell is ever stored — never exact coords.
 *
 * Under-18s (20261203120000_teen_place_tags) can tag a place too, but never automatically:
 * they search by name (their phone's and photo's position are never used) and are told who
 * can see it before it's added (Ofcom ICU F1.6 / F2.2, ICO Children's Code standard 10).
 * Adults never see teens' posts on place pages or the map.
 */
export function LocationField({
  attachLocation,
  label,
  mediaGps,
  onChange,
  minor = false,
}: {
  attachLocation: boolean;
  label: string | null;
  mediaGps: { latitude: number; longitude: number } | null;
  onChange: (v: LocationValue) => void;
  /** An under-18 is posting: search by name only, and a warning before a place is added. */
  minor?: boolean;
}) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [origin, setOrigin] = useState<{ lat: number; lon: number } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const openPicker = async () => {
    if (minor) {
      setOrigin(null); // a teen searches by name: their position is never used
      setPickerOpen(true);
      return;
    }
    setBusy(true);
    try {
      const coords = mediaGps
        ? { lat: mediaGps.latitude, lon: mediaGps.longitude }
        : await getCurrentCoords();
      // Without a location there's nothing "nearby" to offer, but any place can be searched.
      setOrigin(coords);
      setPickerOpen(true);
    } finally {
      setBusy(false);
    }
  };

  const select = async (p: NearbyPlace) => {
    if (minor) {
      const ok = await confirm(
        'Add this place?',
        `Anyone who can see this post will see “${p.name}”. Adults never see your posts on place pages or the map.`,
        'Add place',
      );
      if (!ok) return;
    }
    // A city, region or address isn't a place to tag the post to (it would be
    // a pin at the city centre); the post keeps just the area. Apple gives
    // those no id at all; Google does, with these types.
    const isPlace = isNamedPlace(p);
    onChange({
      attachLocation: true,
      locationCell: coarseCell(p.lat, p.lon),
      locationLabel: p.name,
      placeRef: isPlace ? { provider: p.provider!, provider_place_id: p.provider_place_id! } : null,
    });
    setPickerOpen(false);
  };

  const remove = () => onChange({ attachLocation: false, locationCell: null, locationLabel: null, placeRef: null });

  return (
    <View style={[styles.card, { borderColor: theme.border }]}>
      {attachLocation && label ? (
        <View style={styles.row}>
          <Ionicons name="location" size={20} color={BRAND.accent} />
          <View style={styles.rowText}>
            <ThemedText type="default" numberOfLines={1}>
              {label}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Shares only an approximate area, never your exact position.
            </ThemedText>
          </View>
          <Pressable onPress={openPicker} hitSlop={8} accessibilityRole="button">
            <ThemedText type="small" style={{ color: BRAND.accent, fontWeight: '600' }}>
              Change
            </ThemedText>
          </Pressable>
          <Pressable onPress={remove} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove location">
            <Ionicons name="close-circle" size={20} color={theme.textSecondary} />
          </Pressable>
        </View>
      ) : (
        <Pressable
          style={styles.row}
          onPress={openPicker}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Add location">
          <Ionicons name="location-outline" size={20} color={theme.text} />
          <View style={styles.rowText}>
            <ThemedText type="default">Add location</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {minor
                ? 'Search for a place by name. Your position is never used.'
                : 'Shares only an approximate area, never your exact position.'}
            </ThemedText>
          </View>
          {busy ? (
            <ActivityIndicator color={theme.textSecondary} />
          ) : (
            <Ionicons name="chevron-forward" size={18} color={theme.textSecondary} />
          )}
        </Pressable>
      )}

      <LocationPicker
        visible={pickerOpen}
        origin={origin}
        onClose={() => setPickerOpen(false)}
        onSelect={(p) => void select(p)}
        searchHint={minor ? 'Search for a place, town or country by name.' : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  rowText: { flex: 1, gap: 2 },
});
