import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Avatar } from '@/components/ui/avatar';
import { useTheme } from '@/hooks/use-theme';
import { fetchTagSuggestions, relationLabel, type TagSuggestion } from '@/lib/tag-suggestions';

const ROW_HEIGHT = 48;
const WAIT_MS = 150;

/**
 * People to tag, shown above the comment box while an "@word" is being typed: people you
 * follow and people who follow you, narrowed by the letters after the @. Shows nothing
 * when no one matches, so typing a handle by hand is never in the way.
 */
export function TagSuggestions({
  query,
  postId,
  onPick,
}: {
  query: string;
  postId?: string | null;
  onPick: (handle: string) => void;
}) {
  const theme = useTheme();
  const [people, setPeople] = useState<TagSuggestion[]>([]);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      fetchTagSuggestions(query, postId)
        .then((rows) => {
          if (live) setPeople(rows);
        })
        .catch(() => {
          if (live) setPeople([]);
        });
    }, WAIT_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, postId]);

  if (people.length === 0) return null;

  return (
    <View
      accessibilityLabel="People to tag"
      style={[styles.wrap, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
      <ScrollView
        keyboardShouldPersistTaps="always"
        style={{ maxHeight: ROW_HEIGHT * 4.5 }}
        showsVerticalScrollIndicator={people.length > 4}>
        {people.map((p, i) => (
          <Pressable
            key={p.id}
            accessibilityRole="button"
            accessibilityLabel={`Tag @${p.handle}`}
            onPress={() => onPick(p.handle)}
            style={({ pressed }) => [
              styles.row,
              i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border } : null,
              pressed ? { backgroundColor: theme.backgroundSelected } : null,
            ]}>
            <Avatar uri={p.avatar_url} name={p.display_name} handle={p.handle} size={32} />
            <View style={styles.text}>
              <ThemedText type="smallBold" numberOfLines={1}>
                {p.handle}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                {p.display_name ? `${p.display_name} · ` : ''}
                {relationLabel(p.relation)}
              </ThemedText>
            </View>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    overflow: 'hidden',
  },
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
  },
  text: { flex: 1, minWidth: 0 },
});
