import { Ionicons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { GifTray } from '@/components/media-editor/gif-tray';
import { STICKERS } from '@/components/media-editor/types';
import {
  PHIXR_STICKERS,
  STICKER_TABS,
  StickerGlyph,
  type StickerSet,
} from '@/components/stickers/phixr-stickers';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import type { Gif } from '@/lib/giphy';
import { AppText } from '@/components/ui/app-text';

type Tab = StickerSet | 'emoji' | 'gifs';
const TABS: { key: Tab; label: string }[] = [...STICKER_TABS, { key: 'gifs', label: 'GIFs' }];

/** The quick row: a mix of Phixr's own stickers, most-used kinds first. */
const QUICK = [
  'phixr:heart',
  'phixr:yum',
  'phixr:flame',
  'phixr:ten',
  'phixr:omg',
  'phixr:star',
  'phixr:love-it',
  'phixr:lol',
  'phixr:thumbs-up',
  'phixr:vibes',
  'phixr:hundred',
  'phixr:sparkle',
];

/**
 * Stickers for the comment composer (reports #104/#105). Collapsed: one scrolling row
 * of Phixr stickers plus the expand handle. Expanded: Words / Icons / Doodles / Emoji /
 * GIFs, like the editor's tray. Phixr stickers and GIFs post straight away as their own
 * comment and fold the tray; emoji go into the text box. Each tab keeps its scroll.
 */
export function CommentStickerTray({
  onSticker,
  onGif,
  onEmoji,
}: {
  onSticker: (glyph: string) => void;
  onGif: (gif: Gif) => void;
  onEmoji: (emoji: string) => void;
}) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<Tab>('words');
  const offsets = useRef<Record<string, number>>({});
  const restored = useRef<string | null>(null);
  const scrollRef = useRef<ScrollView>(null);

  const pick = (fn: () => void) => {
    fn();
    setExpanded(false);
  };

  const handle = (
    <Pressable
      onPress={() => {
        restored.current = null;
        setExpanded((e) => !e);
      }}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={expanded ? 'Show fewer stickers' : 'Show more stickers and GIFs'}
      style={styles.handle}>
      <Ionicons name="chevron-up" size={12} color={expanded ? theme.textSecondary : theme.text} />
      <View style={[styles.handleLine, { backgroundColor: theme.textSecondary }]} />
      <View style={[styles.handleLine, { backgroundColor: theme.textSecondary }]} />
      <View style={[styles.handleLine, { backgroundColor: theme.textSecondary }]} />
      <Ionicons name="chevron-down" size={12} color={expanded ? theme.text : theme.textSecondary} />
    </Pressable>
  );

  if (!expanded) {
    return (
      <View style={styles.quickRow}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.quickScroll}>
          {QUICK.map((g) => (
            <Pressable
              key={g}
              onPress={() => onSticker(g)}
              accessibilityLabel={`Send ${g.replace('phixr:', '')} sticker`}
              style={styles.quickCell}>
              <StickerGlyph glyph={g} size={g === 'phixr:yum' || g.length > 12 ? 20 : 24} />
            </Pressable>
          ))}
        </ScrollView>
        {handle}
      </View>
    );
  }

  const cell = Math.floor((width - 24) / 4);
  const maxH = Math.round(height * 0.38);
  const colors = { text: theme.text, muted: theme.textSecondary, box: theme.backgroundElement };

  return (
    <View>
      <View style={styles.expandedHead}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabs}>
          {TABS.map((t) => {
            const on = t.key === tab;
            return (
              <Pressable
                key={t.key}
                onPressIn={() => {
                  restored.current = null;
                }}
                onPress={() => setTab(t.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                style={[
                  styles.tab,
                  { borderColor: on ? BRAND.accent : theme.border },
                  on && { backgroundColor: BRAND.accent },
                ]}>
                <AppText style={[styles.tabText, { color: on ? '#fff' : theme.textSecondary }]}>
                  {t.label}
                </AppText>
              </Pressable>
            );
          })}
        </ScrollView>
        {handle}
      </View>

      {tab === 'gifs' ? (
        <GifTray
          maxHeight={maxH - 44}
          cellWidth={Math.floor((width - 16 - 8) / 3)}
          colors={colors}
          onPick={(g) => pick(() => onGif(g))}
        />
      ) : (
        <ScrollView
          key={tab}
          ref={scrollRef}
          style={{ maxHeight: maxH }}
          contentContainerStyle={styles.grid}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={32}
          onScroll={(e) => {
            offsets.current[tab] = e.nativeEvent.contentOffset.y;
          }}
          onContentSizeChange={() => {
            if (restored.current === tab) return;
            restored.current = tab;
            const y = offsets.current[tab] ?? 0;
            if (y > 0) scrollRef.current?.scrollTo({ y, animated: false });
          }}>
          {tab === 'emoji'
            ? STICKERS.map((e) => (
                <Pressable
                  key={e}
                  style={[styles.cell, { width: cell }]}
                  onPress={() => pick(() => onEmoji(e))}>
                  <AppText style={{ fontSize: 30 }}>{e}</AppText>
                </Pressable>
              ))
            : PHIXR_STICKERS.filter((s) => s.set === tab).map((s) => (
                <Pressable
                  key={s.id}
                  style={[styles.cell, { width: cell }]}
                  accessibilityLabel={`Send ${s.label} sticker`}
                  onPress={() => pick(() => onSticker(s.id))}>
                  <StickerGlyph glyph={s.id} size={tab === 'words' ? 26 : 32} />
                </Pressable>
              ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  quickRow: { flexDirection: 'row', alignItems: 'center' },
  quickScroll: { alignItems: 'center', gap: 4, paddingRight: 6 },
  quickCell: {
    height: 40,
    minWidth: 40,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handle: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, gap: 2 },
  handleLine: { width: 18, height: 2, borderRadius: 1 },
  expandedHead: { flexDirection: 'row', alignItems: 'center' },
  tabs: { gap: 6, paddingVertical: 4, paddingRight: 6 },
  tab: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tabText: { fontSize: 13, fontWeight: '600' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingVertical: 4 },
  cell: { height: 64, alignItems: 'center', justifyContent: 'center' },
});
