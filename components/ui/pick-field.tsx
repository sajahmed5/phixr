import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import { FlatList, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { AppTextInput } from '@/components/ui/app-text';
import { BRAND } from '@/constants/config';
import type { Place } from '@/constants/countries';
import { useTheme } from '@/hooks/use-theme';
import { useKeyboardHeight } from '@/lib/use-keyboard-height';

/** Letters only, without accents: "cote" finds Côte d’Ivoire. */
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z ]/g, '')
    .toLowerCase();

/** What people type for places whose listed name is different. */
const ALSO: Record<string, string> = { GB: 'uk great britain england scotland wales', US: 'usa america', AE: 'uae dubai' };

/** A labelled field that opens a searchable list. */
export function PickField({
  label,
  hint,
  error,
  placeholder,
  options,
  value,
  onPick,
}: {
  label: string;
  hint?: string | null;
  error?: string | null;
  placeholder: string;
  options: Place[];
  value: string | null;
  onPick: (code: string) => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const chosen = options.find((o) => o.code === value);
  const shown = useMemo(() => {
    const q = plain(text).trim();
    return q ? options.filter((o) => plain(`${o.name} ${ALSO[o.code] ?? ''}`).includes(q)) : options;
  }, [options, text]);
  const close = () => {
    setOpen(false);
    setText('');
  };
  return (
    <View style={styles.container}>
      <ThemedText type="smallBold" style={styles.label}>
        {label}
      </ThemedText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${chosen?.name ?? 'not chosen'}`}
        onPress={() => setOpen(true)}
        style={[styles.field, { borderColor: error ? theme.danger : theme.border, backgroundColor: theme.background }]}>
        <ThemedText
          type="default"
          numberOfLines={1}
          style={[styles.fill, { color: chosen ? theme.text : theme.textSecondary }]}>
          {chosen?.name ?? placeholder}
        </ThemedText>
        <Ionicons name="chevron-down" size={18} color={theme.textSecondary} />
      </Pressable>
      {error ? (
        <ThemedText type="small" style={[styles.helper, { color: theme.danger }]}>
          {error}
        </ThemedText>
      ) : hint ? (
        <ThemedText type="small" themeColor="textSecondary" style={styles.helper}>
          {hint}
        </ThemedText>
      ) : null}

      <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.background, paddingTop: Platform.OS === 'ios' ? 18 : insets.top + 10 },
          ]}>
          <View style={styles.head}>
            <ThemedText type="default" style={styles.bold}>
              {label}
            </ThemedText>
            <Pressable accessibilityRole="button" onPress={close} hitSlop={10}>
              <ThemedText type="default" style={{ color: BRAND.accent }}>
                Cancel
              </ThemedText>
            </Pressable>
          </View>
          <AppTextInput
            accessibilityLabel="Search"
            placeholder="Search"
            placeholderTextColor={theme.textSecondary}
            value={text}
            onChangeText={setText}
            autoCorrect={false}
            autoCapitalize="words"
            style={[styles.search, { color: theme.text, backgroundColor: theme.backgroundElement }]}
          />
          <FlatList
            data={shown}
            keyExtractor={(o) => o.code}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: keyboard > 0 ? keyboard + 16 : insets.bottom + 16 }}
            ListEmptyComponent={
              <ThemedText type="small" themeColor="textSecondary" style={styles.empty}>
                Nothing matches that.
              </ThemedText>
            }
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: item.code === value }}
                onPress={() => {
                  onPick(item.code);
                  close();
                }}
                style={[styles.row, { borderBottomColor: theme.border }]}>
                <ThemedText type="default" style={styles.fill}>
                  {item.name}
                </ThemedText>
                {item.code === value ? <Ionicons name="checkmark" size={20} color={BRAND.accent} /> : null}
              </Pressable>
            )}
          />
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 6 },
  label: { marginLeft: 2 },
  helper: { marginLeft: 2 },
  fill: { flex: 1 },
  bold: { fontWeight: '700' },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  sheet: { flex: 1 },
  head: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 12 },
  search: { marginHorizontal: 20, marginBottom: 8, borderRadius: 12, paddingHorizontal: 14, height: 44, fontSize: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  empty: { textAlign: 'center', marginTop: 24 },
});
