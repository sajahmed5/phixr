import { ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { NO_FILTER, PLACE_KINDS, type MapFilter } from '@/lib/place-kinds';

/** Report 114: what the Local map shows. Changes apply as you tap. */
export function MapFilterSheet({
  visible,
  filter,
  onChange,
  onClose,
}: {
  visible: boolean;
  filter: MapFilter;
  onChange: (f: MapFilter) => void;
  onClose: () => void;
}) {
  // At least one of the two stays on: an empty map helps nobody.
  const toggle = (key: 'photos' | 'businesses') => {
    const next = { ...filter, [key]: !filter[key] };
    if (next.photos || next.businesses) onChange(next);
  };
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.content}>
        <ThemedText type="smallBold">Show</ThemedText>
        <View style={styles.row}>
          <Chip label="People’s photos" selected={filter.photos} onPress={() => toggle('photos')} />
          <Chip label="Businesses" selected={filter.businesses} onPress={() => toggle('businesses')} />
        </View>
        <ThemedText type="smallBold">Kinds of place</ThemedText>
        <View style={styles.row}>
          {PLACE_KINDS.map((k) => {
            const on = filter.kinds.includes(k.key);
            return (
              <Chip
                key={k.key}
                label={k.label}
                selected={on}
                onPress={() =>
                  onChange({ ...filter, kinds: on ? filter.kinds.filter((x) => x !== k.key) : [...filter.kinds, k.key] })
                }
              />
            );
          })}
        </View>
        <ThemedText type="small" themeColor="textSecondary">
          Choose none to see every kind. Photos with no place are hidden while a kind is chosen.
        </ThemedText>
        <Button title="Show on the map" onPress={onClose} />
        <Button title="Clear" variant="secondary" onPress={() => onChange(NO_FILTER)} />
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 12, paddingBottom: 36 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
