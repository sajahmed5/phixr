import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View, ScrollView } from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { formatRelative } from '@/lib/relative-time';
import {
  getConversations,
  markConversationUnread,
  setConversationArchived,
  setConversationPinned,
  setMuted,
  onAppForeground,
  subscribeToInbox,
  type Conversation,
} from '@/lib/messages';
import { markInboxSeen } from '@/lib/inbox-badge';
import { loadInbox, saveInbox } from '@/lib/message-cache';
import { ownWords } from '@/lib/stories';
import { useRefresh } from '@/lib/use-refresh';
import { BRAND } from '@/constants/config';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppTextInput } from '@/components/ui/app-text';
import { NameWithTick } from '@/components/ui/tick';

export default function MessagesScreen() {
  const theme = useTheme();
  // A page of its own now (no tab bar): keep the list and the new-message button above
  // the home indicator.
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const uid = user?.id;
  const [items, setItems] = useState<Conversation[]>([]);
  const [tab, setTab] = useState<'messages' | 'general' | 'requests'>('messages');
  // Part 12E: per-conversation folder (Primary = 'messages' tab, General, Requests).
  const [folders, setFolders] = useState<Map<string, string>>(new Map());
  const [showArchived, setShowArchived] = useState(false);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const openRow = useRef<Swipeable | null>(null);
  // #109: an open swipe row closes on any other touch (another row, the header, a scroll).
  const closeOpenRow = useCallback(() => {
    openRow.current?.close();
    openRow.current = null;
  }, []);
  // #108: archived chats sit in a row ABOVE the list, scrolled out of view; pulling the
  // list down reveals it (like WhatsApp). listH pads short lists so it can stay hidden.
  const listRef = useRef<FlatList<Conversation>>(null);
  const [listH, setListH] = useState(0);

  const load = useCallback(async () => {
    try {
      const [convos, f] = await Promise.all([
        getConversations(),
        import('@/lib/showcase').then((m) => m.getMyFolders()).catch(() => new Map<string, string>()),
      ]);
      setItems(convos);
      setFolders(f);
      if (uid) void saveInbox(uid, convos);
    } catch {
      // No signal: show the last inbox we saw so chats can still be opened (and new
      // messages written — they send once the connection is back).
      if (uid) {
        const cached = await loadInbox(uid);
        if (cached) setItems((prev) => (prev.length ? prev : cached));
      }
    } finally {
      setLoading(false);
    }
  }, [uid]);

  const refresh = useRefresh(load);

  // Reload on focus + live-refresh when a message lands in any of my conversations.
  useFocusEffect(
    useCallback(() => {
      markInboxSeen(); // clear the tab badge on open (even if messages stay unread)
      void load();
      const unsub = subscribeToInbox(() => void load());
      // Back from the background: messages that landed meanwhile weren't delivered live.
      const offForeground = onAppForeground(() => void load());
      return () => {
        unsub();
        offForeground();
      };
    }, [load]),
  );

  const requestCount = useMemo(() => items.filter((c) => c.is_request).length, [items]);
  const archivedCount = useMemo(() => items.filter((c) => c.archived && !c.is_request).length, [items]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter((c) => {
        if (showArchived) return c.archived && !c.is_request;
        if (c.archived) return false;
        if (tab === 'requests') return c.is_request;
        if (c.is_request) return false;
        const folder = folders.get(c.id) ?? 'primary';
        return tab === 'general' ? folder === 'general' : folder !== 'general';
      })
      .filter((c) => {
        if (!q) return true;
        const name = c.type === 'group' ? c.name ?? 'Group' : c.other_display_name ?? '';
        return (
          name.toLowerCase().includes(q) ||
          (c.other_handle ?? '').toLowerCase().includes(q) ||
          (c.last_body ?? '').toLowerCase().includes(q)
        );
      });
  }, [items, tab, query, showArchived, folders]);

  const archivedRowShown = !showArchived && tab !== 'requests' && archivedCount > 0 && !query.trim();
  // Start with the archived row tucked above the top; pull down to reveal it. Only when
  // the view changes (tab, archive mode, first load), not on every live inbox refresh.
  const hideKey = `${tab}|${showArchived}|${archivedRowShown}|${loading}|${listH > 0}`;
  useEffect(() => {
    if (!archivedRowShown || loading || !listH) return;
    const t = setTimeout(() => listRef.current?.scrollToOffset({ offset: ARCHIVED_ROW_H, animated: false }), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideKey]);

  return (
    <ThemedView style={{ flex: 1 }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        onTouchStart={closeOpenRow}
        style={styles.tabsScroll}
        contentContainerStyle={styles.tabs}>
        {(['messages', 'general', 'requests'] as const).map((t) => (
          <Pressable
            key={t}
            onPress={() => {
              setTab(t);
              setShowArchived(false);
            }}
            style={[styles.tab, !showArchived && tab === t && { borderBottomColor: theme.tint, borderBottomWidth: 2 }]}>
            <ThemedText type="smallBold" style={{ color: !showArchived && tab === t ? theme.text : theme.textSecondary }}>
              {t === 'messages' ? 'Primary' : t === 'general' ? 'General' : `Requests${requestCount ? ` (${requestCount})` : ''}`}
            </ThemedText>
          </Pressable>
        ))}
        {showArchived ? (
          <Pressable
            onPress={() => setShowArchived(false)}
            style={styles.tab}
            accessibilityRole="button"
            accessibilityLabel="Back to chats">
            <ThemedText type="smallBold" style={{ color: theme.tint }}>
              Back
            </ThemedText>
          </Pressable>
        ) : null}
      </ScrollView>

      <View
        onTouchStart={closeOpenRow}
        style={[styles.search, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
        <Ionicons name="search" size={16} color={theme.textSecondary} />
        <AppTextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search conversations"
          placeholderTextColor={theme.textSecondary}
          style={[styles.searchInput, { color: theme.text }]}
          autoCorrect={false}
        />
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.textSecondary} />
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={shown}
          keyExtractor={(c) => c.id}
          refreshControl={<RefreshControl {...refresh} tintColor={theme.textSecondary} />}
          onLayout={(e) => setListH(e.nativeEvent.layout.height)}
          onScrollBeginDrag={closeOpenRow}
          contentContainerStyle={[
            { paddingBottom: insets.bottom + 96, flexGrow: 1 },
            // Tall enough to scroll the archived row out of sight even with few chats.
            archivedRowShown && listH ? { minHeight: listH + ARCHIVED_ROW_H } : null,
          ]}
          ListHeaderComponent={
            archivedRowShown ? (
              <Pressable
                onPress={() => {
                  closeOpenRow();
                  setShowArchived(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={`Archived chats, ${archivedCount}`}
                style={[styles.archivedRow, { borderBottomColor: theme.border }]}>
                <View style={[styles.archivedIcon, { backgroundColor: theme.backgroundElement }]}>
                  <Ionicons name="archive-outline" size={18} color={theme.text} />
                </View>
                <ThemedText type="smallBold" style={{ flex: 1 }}>
                  Archived
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {archivedCount}
                </ThemedText>
                <Ionicons name="chevron-forward" size={16} color={theme.textSecondary} />
              </Pressable>
            ) : null
          }
          // Taps on the empty space below the chats close an open swipe row (#109).
          ListFooterComponent={<Pressable style={{ flex: 1, minHeight: 40 }} onPress={closeOpenRow} />}
          ListFooterComponentStyle={{ flexGrow: 1 }}
          renderItem={({ item }) => (
            <ConversationRow
              conversation={item}
              meId={user?.id}
              onOpen={() => router.push({ pathname: '/conversation/[id]', params: { id: item.id } })}
              onMute={async () => {
                await setMuted(item.id, !item.muted);
                void load();
              }}
              onUnread={async () => {
                await markConversationUnread(item.id);
                void load();
              }}
              onArchive={async () => {
                await setConversationArchived(item.id, !item.archived);
                void load();
              }}
              onPin={async () => {
                await setConversationPinned(item.id, !item.pinned);
                void load();
              }}
              folder={(folders.get(item.id) ?? 'primary') as 'primary' | 'general'}
              onMoveFolder={async () => {
                const { setConversationFolder } = await import('@/lib/showcase');
                const next = (folders.get(item.id) ?? 'primary') === 'general' ? 'primary' : 'general';
                await setConversationFolder(item.id, next);
                void load();
              }}
              openRowRef={openRow}
            />
          )}
          ListEmptyComponent={
            <View style={styles.empty}>
              <ThemedText type="default" themeColor="textSecondary" style={{ textAlign: 'center' }}>
                {showArchived
                  ? 'No archived chats.'
                  : tab === 'requests'
                    ? 'No message requests.'
                    : 'No conversations yet.'}
              </ThemedText>
            </View>
          }
        />
      )}

      <Pressable
        onPress={() => router.push('/messages/new')}
        style={[styles.fab, { backgroundColor: BRAND.accent, bottom: insets.bottom + 16 }]}
        accessibilityLabel="New message">
        <Ionicons name="create-outline" size={24} color="#fff" />
      </Pressable>
    </ThemedView>
  );
}

function ConversationRow({
  conversation: c,
  meId,
  onOpen,
  onMute,
  onUnread,
  onArchive,
  onPin,
  folder,
  onMoveFolder,
  openRowRef,
}: {
  conversation: Conversation;
  meId?: string;
  onOpen: () => void;
  onMute: () => void;
  onUnread: () => void;
  onArchive: () => void;
  onPin: () => void;
  /** Part 12E: Primary/General folder + manual move. */
  folder: 'primary' | 'general';
  onMoveFolder: () => void;
  openRowRef: React.MutableRefObject<Swipeable | null>;
}) {
  const theme = useTheme();
  const rowRef = useRef<Swipeable | null>(null);
  const title = c.type === 'group' ? c.name ?? 'Group' : c.other_display_name ?? c.other_handle ?? 'Unknown';
  const avatar = c.type === 'group' ? c.avatar_url : c.other_avatar_url;
  const mine = c.last_sender_id === meId;
  const preview = c.last_shared
    ? '📷 Shared a post'
    : c.last_media
      ? '📷 Photo'
      : c.last_body
        ? ownWords(c.last_body, mine)
        : 'No messages yet';

  return (
    <Swipeable
      ref={(r) => {
        rowRef.current = r;
      }}
      onSwipeableWillOpen={() => {
        if (openRowRef.current && openRowRef.current !== rowRef.current) openRowRef.current.close();
        openRowRef.current = rowRef.current;
      }}
      onSwipeableClose={() => {
        if (openRowRef.current === rowRef.current) openRowRef.current = null;
      }}
      renderLeftActions={() => (
        <View style={styles.actions}>
          <Pressable
            onPress={() => {
              rowRef.current?.close();
              onUnread();
            }}
            style={[styles.action, { backgroundColor: theme.backgroundElement }]}>
            <Ionicons name="mail-unread-outline" size={18} color={theme.text} />
            <ThemedText type="small">Unread</ThemedText>
          </Pressable>
        </View>
      )}
      renderRightActions={() => (
        <View style={styles.actions}>
          <Pressable
            onPress={() => {
              rowRef.current?.close();
              onPin();
            }}
            style={[styles.action, { backgroundColor: theme.backgroundElement }]}>
            <Ionicons name={c.pinned ? 'arrow-down-circle-outline' : 'arrow-up-circle-outline'} size={18} color={theme.text} />
            <ThemedText type="small">{c.pinned ? 'Unpin' : 'Pin'}</ThemedText>
          </Pressable>
          <Pressable
            onPress={() => {
              rowRef.current?.close();
              onMoveFolder();
            }}
            style={[styles.action, { backgroundColor: theme.backgroundElement }]}>
            <Ionicons name="folder-outline" size={18} color={theme.text} />
            <ThemedText type="small">{folder === 'general' ? 'To Primary' : 'To General'}</ThemedText>
          </Pressable>
          <Pressable
            onPress={() => {
              rowRef.current?.close();
              onMute();
            }}
            style={[styles.action, { backgroundColor: theme.backgroundElement }]}>
            <Ionicons name={c.muted ? 'notifications' : 'notifications-off'} size={18} color={theme.text} />
            <ThemedText type="small">{c.muted ? 'Unmute' : 'Mute'}</ThemedText>
          </Pressable>
          <Pressable
            onPress={() => {
              rowRef.current?.close();
              onArchive();
            }}
            style={[styles.action, { backgroundColor: BRAND.accent }]}>
            <Ionicons name={c.archived ? 'arrow-undo-outline' : 'archive-outline'} size={18} color="#fff" />
            <ThemedText type="small" style={{ color: '#fff' }}>
              {c.archived ? 'Unarchive' : 'Archive'}
            </ThemedText>
          </Pressable>
        </View>
      )}>
      <Pressable
        onPress={() => {
          // #109: with any row's options showing, a tap just puts it back.
          if (openRowRef.current) {
            openRowRef.current.close();
            openRowRef.current = null;
            return;
          }
          onOpen();
        }}
        style={[styles.row, { backgroundColor: theme.background }]}>
        {avatar ? (
          <Image source={{ uri: avatar }} style={styles.avatar} contentFit="cover" />
        ) : (
          <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: theme.backgroundSelected }]}>
            <Ionicons name={c.type === 'group' ? 'people' : 'person'} size={20} color={theme.textSecondary} />
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.rowTop}>
            <NameWithTick handle={c.type === 'group' ? null : c.other_handle} style={{ flex: 1 }}>
              <ThemedText type="smallBold" numberOfLines={1}>
                {title}
              </ThemedText>
            </NameWithTick>
            {c.pinned ? <Ionicons name="arrow-up-circle" size={14} color={theme.tint} /> : null}
            <ThemedText type="small" themeColor="textSecondary">
              {formatRelative(c.last_at)}
            </ThemedText>
          </View>
          <View style={styles.rowBottom}>
            <ThemedText
              type="small"
              themeColor={c.unread ? 'text' : 'textSecondary'}
              numberOfLines={1}
              style={{ flex: 1, fontWeight: c.unread ? '700' : '400' }}>
              {mine ? 'You: ' : ''}
              {preview}
            </ThemedText>
            {c.muted ? <Ionicons name="notifications-off" size={13} color={theme.textSecondary} /> : null}
            {c.unread ? <View style={[styles.dot, { backgroundColor: BRAND.accent }]} /> : null}
          </View>
        </View>
      </Pressable>
    </Swipeable>
  );
}

/** Height of the pull-down "Archived" row (#108). */
const ARCHIVED_ROW_H = 56;

const styles = StyleSheet.create({
  tabsScroll: { flexGrow: 0 },
  archivedRow: {
    height: ARCHIVED_ROW_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  archivedIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, minHeight: 200 },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  tabs: { flexDirection: 'row', paddingHorizontal: 12 },
  tab: { paddingVertical: 10, paddingHorizontal: 12, marginRight: 8 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginVertical: 8,
    paddingHorizontal: 10,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  avatar: { width: 52, height: 52, borderRadius: 26 },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowBottom: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  actions: { flexDirection: 'row' },
  action: { width: 78, alignItems: 'center', justifyContent: 'center', gap: 3 },
  fab: {
    position: 'absolute',
    right: 18,
    bottom: 22,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
});
