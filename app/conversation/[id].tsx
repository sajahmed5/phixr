import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming, ZoomIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BRAND } from '@/constants/config';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ActionMenu, type ActionOption } from '@/components/ui/action-menu';
import { useTheme } from '@/hooks/use-theme';
import { useKeyboardHeight } from '@/lib/use-keyboard-height';
import { useAuth } from '@/lib/auth-context';
import { confirm } from '@/lib/confirm';
import { useOnline } from '@/lib/connectivity';
import { mediaSource } from '@/lib/media';
import { loadThread, saveThread } from '@/lib/message-cache';
import { useOutbox } from '@/lib/outbox-provider';
import { blockUser } from '@/lib/profile';
import {
  deleteMessage,
  getConversation,
  getMessageReactions,
  getMessages,
  leaveConversation,
  markRead,
  onAppForeground,
  reactToMessage,
  reportConversation,
  reportMessage,
  respondToRequest,
  setMuted,
  subscribeToReactions,
  subscribeToThread,
  type ConversationDetail,
  type Message,
  type MessageReaction,
} from '@/lib/messages';
import { ownWords } from '@/lib/stories';
import { AppTextInput } from '@/components/ui/app-text';
import { NameWithTick } from '@/components/ui/tick';
import { useConfirmEmail } from '@/lib/confirm-email';

const QUICK_REACTIONS = ['❤️', '😂', '👍', '😮', '😢', '💯'];

const PAGE = 30;
const REPORT_REASONS = ['Spam', 'Harassment or hate', 'Inappropriate content', 'Other'];

// A message from the outbox that hasn't reached the server yet. Message images still go
// through the SAME upload pipeline as posts (EXIF strip, adult + CSAM scan) before being
// sent — the outbox does that once there's signal, and never sends a blocked image.
type Pending = {
  tempId: string;
  body: string | null;
  mediaUri: string | null;
  replyToId: string | null;
  status: 'waiting' | 'sending' | 'failed';
  error: string | null;
  created_at: string;
};

export default function ConversationScreen() {
  'use no memo'; // opt out of React Compiler: it can't model the optimistic async
  // setState-after-await flow here (send → await → reconcile). Behaviour is correct.
  // Part 13A: `as` = business id when a team member works the business inbox.
  // Replies then go through send_message_as_business (the customer sees the
  // business; the activity log records who really sent it).
  const { id: cid, as: asBusiness } = useLocalSearchParams<{ id: string; as?: string }>();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const { user } = useAuth();
  const minor = useAuth().profile?.age_band === 'minor';
  const { ask } = useConfirmEmail();
  const meId = user?.id;
  const acting = typeof asBusiness === 'string' && asBusiness.length > 0 && asBusiness !== meId;
  const bubbleMeId = acting ? asBusiness : meId;

  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const { messages: outbox, enqueueMessage, retryMessage, removeMessage } = useOutbox();
  const online = useOnline();
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [text, setText] = useState('');
  const [reply, setReply] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const [typingName, setTypingName] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [reportTarget, setReportTarget] = useState<Message | 'conversation' | null>(null);
  const [msgMenu, setMsgMenu] = useState<Message | null>(null);
  const [reactions, setReactions] = useState<MessageReaction[]>([]);

  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSent = useRef(0);
  const sendTypingRef = useRef<(uid: string, handle: string) => void>(() => {});

  const other = useMemo(() => detail?.members.find((m) => m.id !== bubbleMeId), [detail, bubbleMeId]);
  const myHandle = useMemo(() => detail?.members.find((m) => m.id === meId)?.handle ?? 'Someone', [detail, meId]);
  const title = detail?.type === 'group' ? detail?.name ?? 'Group' : other?.display_name ?? other?.handle ?? '';

  const refreshReactions = useCallback(async () => {
    if (!cid) return;
    try {
      setReactions(await getMessageReactions(cid));
    } catch {
      /* ignore */
    }
  }, [cid]);

  const refresh = useCallback(async () => {
    if (!cid) return;
    try {
      const [d, msgs] = await Promise.all([getConversation(cid), getMessages(cid, PAGE)]);
      setDetail(d);
      setMessages(msgs);
      setHasOlder(msgs.length === PAGE);
      if (meId) void saveThread(meId, acting ? `${cid}:${asBusiness}` : cid, d, msgs);
      if (!acting) void markRead(cid); // team members aren't conversation members
    } catch {
      // No signal: show the last copy we saw. New messages can still be written — they
      // wait in the outbox and send when the connection is back.
      if (!meId) return;
      const cached = await loadThread(meId, acting ? `${cid}:${asBusiness}` : cid);
      if (cached) {
        setDetail((prev) => prev ?? cached.detail);
        setMessages((prev) => (prev.length ? prev : cached.messages));
      }
    }
  }, [cid, acting, asBusiness, meId]);

  // Mirror `messages` into a ref so the realtime merge below stays referentially stable
  // (a dep on `messages` would re-subscribe the channel on every message).
  const messagesRef = useRef<Message[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // A realtime message event pulls only the newest few rows and merges them in. The old
  // handler refetched the whole screen (conversation detail + 30 messages, re-signing all
  // their media + every reaction in the conversation) on EVERY message — ~6 requests per
  // incoming message, more in groups where each markRead rippled to every open client.
  // `count`: 8 for a live event; a full page when catching up after the app was away.
  const mergeNewest = useCallback(async (count = 8) => {
    if (!cid) return;
    try {
      const newest = await getMessages(cid, count);
      const known = new Set(messagesRef.current.map((m) => m.id));
      const fresh = newest.filter((m) => !known.has(m.id));
      const byId = new Map(newest.map((m) => [m.id, m]));
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...newest.filter((m) => !seen.has(m.id)), ...prev.map((m) => byId.get(m.id) ?? m)];
      });
      // Move my read cursor only for someone ELSE's message — marking on own sends
      // just triggered member-change events for everyone with the chat open.
      if (!acting && fresh.some((m) => m.sender_id !== meId)) void markRead(cid);
    } catch {
      // Best-effort; the next full refresh (reopen/reconnect) reconciles.
    }
  }, [cid, acting, meId]);

  // React to a message (double-tap → 💯, or the reaction row). Toggles off if I tap the
  // same emoji again. Optimistic; realtime + refetch reconcile.
  const reactTo = useCallback(
    async (messageId: string, emoji: string) => {
      if (!meId) return;
      const mineNow = reactions.find((r) => r.message_id === messageId && r.user_id === meId);
      const target = mineNow?.emoji === emoji ? '' : emoji;
      setReactions((prev) => {
        const others = prev.filter((r) => !(r.message_id === messageId && r.user_id === meId));
        return target ? [...others, { message_id: messageId, user_id: meId, emoji: target }] : others;
      });
      setMsgMenu(null);
      try {
        await reactToMessage(messageId, target);
      } catch {
        void refreshReactions();
      }
    },
    [reactions, meId, refreshReactions],
  );

  // initial load + realtime subscription
  useEffect(() => {
    if (!cid) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount loader for this thread
    setLoading(true);
    void refresh().finally(() => alive && setLoading(false));
    void refreshReactions(); // once on open; reaction events keep it fresh after that
    // Read-receipt updates arrive once per member per message — collapse the burst into
    // one get_conversation call instead of one per member.
    let memberTimer: ReturnType<typeof setTimeout> | null = null;
    // Catch up after time away (app in the background, or the live connection dropped):
    // messages, read receipts and reactions sent meanwhile were never delivered live.
    // Merged in, so older messages you'd scrolled back to stay put.
    const resync = () => {
      void mergeNewest(PAGE);
      void getConversation(cid).then((d) => alive && setDetail(d)).catch(() => {});
      void refreshReactions();
    };
    const offForeground = onAppForeground(resync);
    const sub = subscribeToThread(cid, {
      onResync: resync,
      onMessage: () => void mergeNewest(),
      onMemberChange: () => {
        if (memberTimer) clearTimeout(memberTimer);
        memberTimer = setTimeout(() => void getConversation(cid).then((d) => alive && setDetail(d)), 1500);
      },
      onTyping: ({ userId, handle }) => {
        if (userId === meId) return;
        setTypingName(handle);
        if (typingTimer.current) clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => setTypingName(null), 3500);
      },
    });
    sendTypingRef.current = sub.sendTyping;
    const unsubReacts = subscribeToReactions(() => void refreshReactions());
    return () => {
      alive = false;
      offForeground();
      sub.unsubscribe();
      unsubReacts();
      if (typingTimer.current) clearTimeout(typingTimer.current);
      if (memberTimer) clearTimeout(memberTimer);
    };
  }, [cid, refresh, mergeNewest, refreshReactions, meId]);

  const loadOlder = useCallback(async () => {
    if (loadingOlder || !hasOlder || messages.length === 0) return;
    setLoadingOlder(true);
    try {
      const older = await getMessages(cid, PAGE, messages[messages.length - 1].created_at);
      setMessages((prev) => [...prev, ...older]);
      setHasOlder(older.length === PAGE);
    } finally {
      setLoadingOlder(false);
    }
  }, [cid, loadingOlder, hasOlder, messages]);

  const onChangeText = useCallback(
    (t: string) => {
      setText(t);
      const now = Date.now();
      // When acting as a business, never broadcast the member's own handle.
      if (!acting && meId && now - lastTypingSent.current > 1500) {
        lastTypingSent.current = now;
        sendTypingRef.current(meId, myHandle);
      }
    },
    [acting, meId, myHandle],
  );

  // Every message goes through the outbox: saved on the phone first, then sent in order —
  // straight away with signal, or as soon as it returns. Business replies are text-only
  // and sent as the business.
  const doSend = useCallback(
    async (opts: { body?: string; mediaUri?: string; replyToId?: string }) => {
      enqueueMessage({
        cid,
        asBusiness: acting && asBusiness ? asBusiness : null,
        body: opts.body ?? null,
        mediaUri: acting ? null : (opts.mediaUri ?? null),
        replyToId: acting ? null : (opts.replyToId ?? null),
      });
    },
    [cid, acting, asBusiness, enqueueMessage],
  );

  // This chat's queued messages, newest first (the list is inverted). A delivered one
  // stays as a placeholder until the refreshed thread contains the real message, so the
  // bubble never blinks out.
  const pending = useMemo<Pending[]>(() => {
    const mine = outbox.filter(
      (m) => m.cid === cid && (acting ? m.asBusiness === asBusiness : !m.asBusiness),
    );
    return mine
      .filter((m) => !(m.status === 'sent' && messages.some((x) => x.id === m.sentId)))
      .map((m) => ({
        tempId: m.clientId,
        body: m.body,
        mediaUri: m.mediaUri,
        replyToId: m.replyToId,
        status: m.status === 'sent' ? ('sending' as const) : m.status,
        error: m.error,
        created_at: m.createdAt,
      }))
      .reverse();
  }, [outbox, cid, acting, asBusiness, messages]);

  // When one of this chat's messages is delivered, load the thread so the real message
  // (with its read receipt) replaces the placeholder.
  const sentKey = outbox
    .filter((m) => m.cid === cid && m.status === 'sent')
    .map((m) => m.sentId)
    .join(',');
  useEffect(() => {
    if (!sentKey) return;
    const t = setTimeout(() => void mergeNewest(), 0);
    return () => clearTimeout(t);
  }, [sentKey, mergeNewest]);

  const onPendingPress = useCallback(
    (p: Pending) => {
      if (p.status !== 'failed') return;
      Alert.alert('Not sent', p.error ?? "This message couldn't be sent.", [
        { text: 'Delete', style: 'destructive', onPress: () => removeMessage(p.tempId) },
        { text: 'Try again', onPress: () => retryMessage(p.tempId) },
        { text: 'Cancel', style: 'cancel' },
      ]);
    },
    [removeMessage, retryMessage],
  );

  const onSendText = useCallback(async () => {
    const body = text.trim();
    if (!body || sending || ask('over')) return;
    setSending(true);
    const replyToId = reply?.id;
    setText('');
    setReply(null);
    await doSend({ body, replyToId });
    setSending(false);
  }, [text, sending, reply, doSend, ask]);

  const onAttach = useCallback(async () => {
    if (ask('over')) return;
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 });
    if (res.canceled || !res.assets[0]) return;
    await doSend({ mediaUri: res.assets[0].uri, replyToId: reply?.id });
    setReply(null);
  }, [doSend, reply, ask]);

  // safety + conversation actions (…)
  const menuOptions = useCallback((): ActionOption[] => {
    if (!detail) return [];
    if (acting) {
      // Team members get safety tools only — mute/block/leave belong to the account.
      return [{ label: 'Report conversation', onPress: () => setReportTarget('conversation') }];
    }
    const opts: ActionOption[] = [];
    if (detail.type === 'direct' && other) {
      opts.push({ label: `View @${other.handle}`, onPress: () => router.push({ pathname: '/u/[handle]', params: { handle: other.handle } }) });
    }
    opts.push({ label: detail.members.find((m) => m.id === meId) ? 'Mute' : 'Mute', onPress: () => void setMuted(cid, true) });
    opts.push({ label: 'Report conversation', onPress: () => setReportTarget('conversation') });
    if (detail.type === 'direct' && other) {
      opts.push({
        label: `Block @${other.handle}`,
        destructive: true,
        onPress: async () => {
          if (!(await confirm('Block this user?', 'They can no longer message you.', 'Block'))) return;
          await blockUser(other.id);
          Alert.alert('Blocked', 'They can no longer message you.');
          router.back();
        },
      });
    }
    const isGroup = detail.type === 'group';
    opts.push({
      label: isGroup ? 'Leave group' : 'Delete conversation',
      destructive: true,
      onPress: async () => {
        const ok = await confirm(
          isGroup ? 'Leave this group?' : 'Delete this conversation?',
          isGroup ? 'You will stop receiving its messages.' : 'This removes it from your inbox.',
          isGroup ? 'Leave' : 'Delete',
        );
        if (!ok) return;
        await leaveConversation(cid);
        router.back();
      },
    });
    return opts;
  }, [detail, acting, other, meId, cid]);

  const combined = useMemo<(Message | Pending)[]>(() => [...pending, ...messages], [pending, messages]);

  if (loading) {
    return (
      <ThemedView style={[styles.container, { paddingTop: insets.top }]}>
        <Header title="" onBack={() => router.back()} onMenu={() => {}} theme={theme} />
        <View style={styles.center}><ActivityIndicator color={theme.textSecondary} /></View>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={[styles.container, { paddingTop: insets.top }]}>
      <Header title={title} tickHandle={detail?.type === 'group' ? null : other?.handle} subtitle={detail?.type === 'group' ? `${detail.members.length} members` : `@${other?.handle ?? ''}`} avatarUrl={detail?.type === 'group' ? detail.avatar_url : other?.avatar_url} onBack={() => router.back()} onMenu={() => setMenu(true)} onPressTitle={() => router.push({ pathname: '/conversation/details', params: { cid } })} theme={theme} />

      {/* #35/#37: explicit keyboard-height padding instead of KeyboardAvoidingView.
          KAV left its padding behind after dismissal ("it won't go lower"), and its
          offset arithmetic added a visible dead gap above the keyboard while typing. */}
      <View style={{ flex: 1, paddingBottom: keyboard }}>
        <FlatList
          data={combined}
          inverted
          keyExtractor={(m) => ('tempId' in m ? m.tempId : m.id)}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8 }}
          onEndReachedThreshold={0.3}
          onEndReached={loadOlder}
          ListFooterComponent={loadingOlder ? <ActivityIndicator style={{ padding: 12 }} color={theme.textSecondary} /> : null}
          renderItem={({ item }) => (
            <MessageBubble
              item={item}
              meId={bubbleMeId}
              isGroup={detail?.type === 'group'}
              seen={isSeen(item, detail, bubbleMeId)}
              reactions={'tempId' in item ? [] : reactions.filter((r) => r.message_id === item.id)}
              onReact={reactTo}
              onLongPress={(m) => setMsgMenu(m)}
              online={online}
              onRetry={onPendingPress}
              onOpenPost={(pid) => router.push({ pathname: '/post/[id]', params: { id: pid } })}
              theme={theme}
            />
          )}
        />

        {combined.length === 0 ? (
          // A brand-new chat: something friendly instead of an empty black screen.
          <View style={styles.emptyChat} pointerEvents="none">
            <Ionicons name="chatbubbles-outline" size={40} color={theme.textSecondary} />
            <ThemedText type="smallBold">
              {detail?.type === 'group' ? 'Say hello to the group' : `Say hi to ${title || 'them'}`}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={{ textAlign: 'center' }}>
              {/* Ofcom ICU F2.4: an under-18's first message with someone reminds them of
                  their options. */}
              {minor
                ? `This is your first message with ${detail?.type === 'group' ? 'this group' : title || 'them'}. If anything makes you uncomfortable, you can block or report them at any time from the ⋯ menu.`
                : 'Messages you send will appear here.'}
            </ThemedText>
          </View>
        ) : null}

        {typingName ? (
          <ThemedText type="small" themeColor="textSecondary" style={styles.typing}>
            {typingName} is typing…
          </ThemedText>
        ) : null}

        {/* Request banner: recipient can accept / delete / block */}
        {detail?.pending_incoming ? (
          <RequestBanner
            handle={other?.handle}
            onAccept={async () => { await respondToRequest(cid, true); void refresh(); }}
            onDelete={async () => { await respondToRequest(cid, false); router.back(); }}
            onBlock={async () => { if (other) { await blockUser(other.id); router.back(); } }}
            theme={theme}
            bottomInset={keyboard > 0 ? 0 : insets.bottom}
          />
        ) : (
          <Composer
            text={text}
            reply={acting ? null : reply}
            onChangeText={onChangeText}
            onSend={onSendText}
            onAttach={acting ? undefined : onAttach}
            onCancelReply={() => setReply(null)}
            disabled={sending}
            hint={
              acting
                ? 'Replying as the business — the customer sees the business name.'
                : detail?.pending_outgoing
                  ? 'Message request — they must accept before you can send more.'
                  : null
            }
            bottomInset={keyboard > 0 ? 8 : insets.bottom}
            theme={theme}
          />
        )}
      </View>

      <ActionMenu visible={menu} options={menuOptions()} onClose={() => setMenu(false)} />
      <ActionMenu
        visible={!!msgMenu}
        emojis={QUICK_REACTIONS}
        onEmoji={(e) => msgMenu && void reactTo(msgMenu.id, e)}
        options={
          msgMenu
            ? [
                ...(acting ? [] : [{ label: 'Reply', onPress: () => setReply(msgMenu) }]),
                ...(msgMenu.sender_id === meId && !msgMenu.deleted_at
                  ? [{ label: 'Delete', destructive: true, onPress: async () => { if (!(await confirm('Delete message?', 'This removes it for everyone.', 'Delete'))) return; await deleteMessage(msgMenu.id); void refresh(); } }]
                  : [{ label: 'Report message', onPress: () => setReportTarget(msgMenu) }]),
              ]
            : []
        }
        onClose={() => setMsgMenu(null)}
      />
      <ActionMenu
        visible={!!reportTarget}
        title="Report"
        options={REPORT_REASONS.map((reason) => ({
          label: reason,
          onPress: async () => {
            const t = reportTarget;
            if (t === 'conversation') await reportConversation(cid, reason);
            else if (t) await reportMessage(t.id, reason);
            Alert.alert('Thanks', 'Our team will review this.');
          },
        }))}
        onClose={() => setReportTarget(null)}
      />
    </ThemedView>
  );
}

function isSeen(item: Message | Pending, detail: ConversationDetail | null, meId?: string): boolean {
  if ('tempId' in item || !detail || detail.type !== 'direct' || item.sender_id !== meId) return false;
  const other = detail.members.find((m) => m.id !== meId);
  return !!other?.last_read_at && other.last_read_at >= item.created_at;
}

function Header({ title, tickHandle, subtitle, avatarUrl, onBack, onMenu, onPressTitle, theme }: { title: string; tickHandle?: string | null; subtitle?: string; avatarUrl?: string | null; onBack: () => void; onMenu: () => void; onPressTitle?: () => void; theme: ReturnType<typeof useTheme> }) {
  return (
    <View style={[styles.header, { borderBottomColor: theme.border }]}>
      <Pressable onPress={onBack} hitSlop={10}><Ionicons name="chevron-back" size={26} color={theme.text} /></Pressable>
      <Pressable style={styles.headerIdentity} onPress={onPressTitle} disabled={!onPressTitle} accessibilityRole="button" accessibilityLabel="Conversation details">
        {title ? (
          avatarUrl ? (
            <Image source={{ uri: avatarUrl }} style={styles.headerAvatar} contentFit="cover" />
          ) : (
            <View style={[styles.headerAvatar, { backgroundColor: theme.border, alignItems: 'center', justifyContent: 'center' }]}>
              <ThemedText type="smallBold">{title.slice(0, 1).toUpperCase()}</ThemedText>
            </View>
          )
        ) : null}
        <View style={{ flex: 1 }}>
          <NameWithTick handle={tickHandle}>
            <ThemedText type="smallBold" numberOfLines={1}>{title}</ThemedText>
          </NameWithTick>
          {subtitle ? <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>{subtitle}</ThemedText> : null}
        </View>
      </Pressable>
      <Pressable onPress={onMenu} hitSlop={10} accessibilityLabel="Conversation options"><Ionicons name="ellipsis-horizontal" size={22} color={theme.text} /></Pressable>
    </View>
  );
}

function MessageBubble({
  item,
  meId,
  isGroup,
  seen,
  reactions,
  online,
  onReact,
  onLongPress,
  onRetry,
  onOpenPost,
  theme,
}: {
  item: Message | Pending;
  meId?: string;
  isGroup?: boolean;
  seen: boolean;
  online: boolean;
  reactions: MessageReaction[];
  onReact: (messageId: string, emoji: string) => void;
  onLongPress: (m: Message) => void;
  onRetry: (p: Pending) => void;
  onOpenPost: (pid: string) => void;
  theme: ReturnType<typeof useTheme>;
}) {
  const isPending = 'tempId' in item;
  const mine = isPending || item.sender_id === meId;
  const deleted = !isPending && !!item.deleted_at;
  const bubbleColor = mine ? BRAND.accent : theme.backgroundElement;
  const textColor = mine ? '#fff' : theme.text;
  const lastTap = useRef(0);

  // A 💯 that pops up over the bubble on a double-tap, then fades.
  const burst = useSharedValue(0);
  const burstStyle = useAnimatedStyle(() => ({ opacity: burst.value, transform: [{ scale: 0.5 + burst.value }] }));
  const playBurst = () => {
    // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value, mutated off-render
    burst.value = withSequence(withTiming(1, { duration: 130 }), withTiming(0, { duration: 430 }));
  };

  // Aggregate reactions by emoji (with count + whether I reacted with it).
  const grouped = new Map<string, { count: number; mine: boolean }>();
  for (const r of reactions) {
    const g = grouped.get(r.emoji) ?? { count: 0, mine: false };
    g.count += 1;
    if (r.user_id === meId) g.mine = true;
    grouped.set(r.emoji, g);
  }

  const onTap = () => {
    if (isPending) {
      onRetry(item);
      return;
    }
    if (deleted) return;
    const now = Date.now();
    if (now - lastTap.current < 300) {
      onReact(item.id, '💯'); // double-tap → 💯
      playBurst();
      lastTap.current = 0;
    } else {
      lastTap.current = now;
    }
  };

  return (
    <Pressable
      onPress={onTap}
      onLongPress={() => !isPending && !deleted && onLongPress(item)}
      style={[styles.bubbleRow, { justifyContent: mine ? 'flex-end' : 'flex-start' }]}>
      <View style={{ maxWidth: '78%' }}>
        {isGroup && !mine && !isPending ? (
          <NameWithTick handle={item.sender_handle} size={12} style={{ marginLeft: 8, marginBottom: 2 }}>
            <ThemedText type="small" themeColor="textSecondary">{item.sender_display_name}</ThemedText>
          </NameWithTick>
        ) : null}
        <View style={[styles.bubble, { backgroundColor: deleted ? 'transparent' : bubbleColor, borderColor: theme.border, borderWidth: deleted ? StyleSheet.hairlineWidth : 0 }]}>
          {deleted ? (
            <ThemedText type="small" themeColor="textSecondary" style={{ fontStyle: 'italic' }}>Message deleted</ThemedText>
          ) : (
            <>
              {!isPending && item.reply_to_id ? (
                <View style={[styles.replyQuote, { borderLeftColor: mine ? 'rgba(255,255,255,0.6)' : theme.tint }]}>
                  <ThemedText type="small" style={{ color: mine ? 'rgba(255,255,255,0.85)' : theme.textSecondary }} numberOfLines={1}>
                    {item.reply_sender ? `@${item.reply_sender}: ` : ''}{item.reply_body ?? 'message'}
                  </ThemedText>
                </View>
              ) : null}
              {!isPending && item.shared_post_id ? (
                <Pressable onPress={() => onOpenPost(item.shared_post_id!)} style={[styles.sharedCard, { borderColor: theme.border }]}>
                  {item.shared_thumb ? <Image source={mediaSource(item.shared_thumb)} style={styles.sharedThumb} contentFit="cover" /> : null}
                  <View style={{ flex: 1, padding: 8 }}>
                    <ThemedText type="small" style={{ color: textColor, fontWeight: '700' }} numberOfLines={1}>@{item.shared_handle}</ThemedText>
                    <ThemedText type="small" style={{ color: textColor }} numberOfLines={2}>{item.shared_caption ?? 'Shared a post'}</ThemedText>
                  </View>
                </Pressable>
              ) : null}
              {isPending && item.mediaUri ? <Image source={{ uri: item.mediaUri }} style={styles.msgImage} contentFit="cover" /> : null}
              {!isPending && item.media_url ? <Image source={mediaSource(item.media_url)} style={styles.msgImage} contentFit="cover" /> : null}
              {item.body ? <ThemedText type="default" style={{ color: textColor }}>{ownWords(item.body, mine)}</ThemedText> : null}
            </>
          )}
        </View>
        {grouped.size > 0 ? (
          <View style={[styles.reactionRow, { justifyContent: mine ? 'flex-end' : 'flex-start' }]}>
            {[...grouped.entries()].map(([emoji, g]) => (
              <Animated.View key={emoji} entering={ZoomIn.springify().damping(13).stiffness(200)}>
                <Pressable
                  onPress={() => !isPending && onReact(item.id, emoji)}
                  style={[styles.reactionChip, { backgroundColor: g.mine ? BRAND.accent : theme.backgroundElement, borderColor: theme.border }]}>
                  <ThemedText type="small" style={{ color: g.mine ? '#fff' : theme.text }}>
                    {emoji}
                    {g.count > 1 ? ` ${g.count}` : ''}
                  </ThemedText>
                </Pressable>
              </Animated.View>
            ))}
          </View>
        ) : null}
        <Animated.Text pointerEvents="none" style={[styles.burst, burstStyle]}>💯</Animated.Text>
        <View style={[styles.meta, { justifyContent: mine ? 'flex-end' : 'flex-start' }]}>
          {isPending && item.status === 'failed' ? (
            <Pressable onPress={() => onRetry(item)} accessibilityRole="button">
              <ThemedText type="small" style={{ color: theme.danger }}>Not sent · Tap for options</ThemedText>
            </Pressable>
          ) : isPending && item.status === 'waiting' && !online ? (
            <View style={styles.waitingRow} accessibilityLabel="Waiting for connection. Sends automatically.">
              <Ionicons name="time-outline" size={12} color={theme.textSecondary} />
              <ThemedText type="small" themeColor="textSecondary">Waiting for connection</ThemedText>
            </View>
          ) : isPending ? (
            <ThemedText type="small" themeColor="textSecondary">Sending…</ThemedText>
          ) : seen ? (
            <ThemedText type="small" themeColor="textSecondary">Seen</ThemedText>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function RequestBanner({ handle, onAccept, onDelete, onBlock, theme, bottomInset }: { handle?: string | null; onAccept: () => void; onDelete: () => void; onBlock: () => void; theme: ReturnType<typeof useTheme>; bottomInset: number }) {
  return (
    <View style={[styles.banner, { borderTopColor: theme.border, paddingBottom: bottomInset + 12 }]}>
      <ThemedText type="small" themeColor="textSecondary" style={{ textAlign: 'center', marginBottom: 8 }}>
        {handle ? `@${handle} wants to send you a message.` : 'New message request.'}
      </ThemedText>
      <View style={styles.bannerRow}>
        <Pressable onPress={onBlock} style={[styles.bannerBtn, { borderColor: theme.border }]}><ThemedText type="small" style={{ color: theme.danger }}>Block</ThemedText></Pressable>
        <Pressable onPress={onDelete} style={[styles.bannerBtn, { borderColor: theme.border }]}><ThemedText type="small">Delete</ThemedText></Pressable>
        <Pressable onPress={onAccept} style={[styles.bannerBtn, { backgroundColor: BRAND.accent, borderColor: BRAND.accent }]}><ThemedText type="small" style={{ color: '#fff', fontWeight: '700' }}>Accept</ThemedText></Pressable>
      </View>
    </View>
  );
}

function Composer({ text, reply, onChangeText, onSend, onAttach, onCancelReply, disabled, hint, bottomInset, theme }: {
  text: string; reply: Message | null; onChangeText: (t: string) => void; onSend: () => void; onAttach?: () => void; onCancelReply: () => void;
  disabled: boolean; hint: string | null; bottomInset: number; theme: ReturnType<typeof useTheme>;
}) {
  // Part 12E: one-tap quick replies in DMs.
  const [quick, setQuick] = useState<{ id: string; shortcut: string; body: string }[]>([]);
  useEffect(() => {
    void import('@/lib/showcase').then(({ getQuickReplies }) =>
      getQuickReplies().then(setQuick).catch(() => {}),
    );
  }, []);
  return (
    <View style={[styles.composerWrap, { borderTopColor: theme.border, paddingBottom: Math.max(bottomInset, 8) }]}>
      {quick.length > 0 && !text ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 12, paddingBottom: 4 }}>
          {quick.slice(0, 4).map((q) => (
            <Pressable
              key={q.id}
              accessibilityRole="button"
              onPress={() => onChangeText(q.body)}
              style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3 }}>
              <ThemedText type="small">⚡ {q.shortcut}</ThemedText>
            </Pressable>
          ))}
        </View>
      ) : null}
      {reply ? (
        <View style={[styles.replyBar, { backgroundColor: theme.backgroundElement }]}>
          <Ionicons name="return-up-back" size={16} color={theme.textSecondary} />
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={{ flex: 1 }}>Replying to {reply.reply_sender ?? reply.sender_display_name}: {reply.body ?? 'message'}</ThemedText>
          <Pressable onPress={onCancelReply} hitSlop={8}><Ionicons name="close" size={16} color={theme.textSecondary} /></Pressable>
        </View>
      ) : null}
      {hint ? <ThemedText type="small" themeColor="textSecondary" style={{ paddingHorizontal: 12, paddingBottom: 4 }}>{hint}</ThemedText> : null}
      <View style={styles.composer}>
        {onAttach ? (
          <Pressable onPress={onAttach} hitSlop={8} accessibilityLabel="Attach image"><Ionicons name="image-outline" size={24} color={theme.textSecondary} /></Pressable>
        ) : null}
        <AppTextInput
          value={text}
          onChangeText={onChangeText}
          placeholder="Message"
          // Typed by hand: no email or contact suggestions above the keyboard. A tapped
          // suggestion is how a login email ended up as a public comment.
          autoComplete="off"
          textContentType="none"
          placeholderTextColor={theme.textSecondary}
          style={[styles.composerInput, { backgroundColor: theme.backgroundElement, color: theme.text }]}
          multiline
        />
        <Pressable onPress={onSend} disabled={disabled || !text.trim()} hitSlop={8} accessibilityLabel="Send">
          <Ionicons name="arrow-up-circle" size={30} color={text.trim() ? theme.tint : theme.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  emptyChat: { position: 'absolute', top: '30%', left: 32, right: 32, alignItems: 'center', gap: 6 },
  container: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  headerIdentity: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerAvatar: { width: 32, height: 32, borderRadius: 16 },
  bubbleRow: { flexDirection: 'row', marginVertical: 3 },
  bubble: { borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, gap: 6 },
  replyQuote: { borderLeftWidth: 2, paddingLeft: 6, marginBottom: 2 },
  sharedCard: { flexDirection: 'row', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', width: 220 },
  sharedThumb: { width: 64, height: 64 },
  msgImage: { width: 200, height: 200, borderRadius: 10, backgroundColor: '#222' },
  meta: { flexDirection: 'row', marginTop: 2, marginHorizontal: 6 },
  waitingRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  reactionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 3, marginHorizontal: 4 },
  reactionChip: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  burst: { position: 'absolute', alignSelf: 'center', top: 6, fontSize: 46 },
  typing: { paddingHorizontal: 16, paddingBottom: 4 },
  banner: { padding: 12, borderTopWidth: StyleSheet.hairlineWidth },
  bannerRow: { flexDirection: 'row', gap: 8, justifyContent: 'center' },
  bannerBtn: { paddingHorizontal: 18, paddingVertical: 9, borderRadius: 8, borderWidth: 1 },
  composerWrap: { borderTopWidth: StyleSheet.hairlineWidth },
  replyBar: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 8, marginTop: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 12, paddingTop: 6 },
  composerInput: { flex: 1, maxHeight: 120, minHeight: 38, borderRadius: 20, paddingHorizontal: 14, paddingTop: 9, paddingBottom: 9, fontSize: 15 },
});
