import { AppState, type AppStateStatus } from 'react-native';

import { isStoragePath, signMediaPaths } from '@/lib/media';
import { awardMessageActivity } from '@/lib/points';
import { supabase } from '@/lib/supabase';

export type Conversation = {
  id: string;
  type: 'direct' | 'group';
  name: string | null;
  avatar_url: string | null;
  other_id: string | null;
  other_handle: string | null;
  other_display_name: string | null;
  other_avatar_url: string | null;
  member_count: number;
  last_body: string | null;
  last_media: boolean;
  last_shared: boolean;
  last_sender_id: string | null;
  last_at: string;
  unread: boolean;
  muted: boolean;
  is_request: boolean;
  archived: boolean;
  pinned: boolean;
};

export type Member = {
  id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  role: 'member' | 'admin';
  last_read_at: string | null;
};

export type ConversationDetail = {
  id: string;
  type: 'direct' | 'group';
  name: string | null;
  avatar_url: string | null;
  created_by: string | null;
  my_role: 'member' | 'admin';
  request_status: 'pending' | 'accepted' | 'rejected' | null;
  pending_incoming: boolean; // a request awaiting MY acceptance
  pending_outgoing: boolean; // I started a request, awaiting the other side
  members: Member[];
};

export type Message = {
  id: string;
  sender_id: string;
  sender_handle: string;
  sender_display_name: string;
  sender_avatar_url: string | null;
  body: string | null;
  media_url: string | null;
  shared_post_id: string | null;
  shared_thumb: string | null;
  shared_caption: string | null;
  shared_handle: string | null;
  reply_to_id: string | null;
  reply_body: string | null;
  reply_sender: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
};

// ---- reads ------------------------------------------------------------------
export async function getConversations(): Promise<Conversation[]> {
  const { data, error } = await supabase.rpc('get_conversations');
  if (error) throw error;
  return (data ?? []) as Conversation[];
}

export async function getConversation(id: string): Promise<ConversationDetail | null> {
  const { data, error } = await supabase.rpc('get_conversation', { _cid: id });
  if (error) throw error;
  return (data ?? null) as ConversationDetail | null;
}

export async function getMessages(cid: string, limit = 30, before?: string): Promise<Message[]> {
  const { data, error } = await supabase.rpc('get_messages', { _cid: cid, _limit: limit, _before: before ?? null });
  if (error) throw error;
  return resolveMessageMedia((data ?? []) as Message[]);
}

/** Sign the private-bucket keys on a batch of messages (message image + shared-post thumb). */
export async function resolveMessageMedia(msgs: Message[]): Promise<Message[]> {
  const paths: string[] = [];
  for (const m of msgs) {
    if (m.media_url && isStoragePath(m.media_url)) paths.push(m.media_url);
    if (m.shared_thumb && isStoragePath(m.shared_thumb)) paths.push(m.shared_thumb);
  }
  if (paths.length === 0) return msgs;
  const signed = await signMediaPaths(paths);
  return msgs.map((m) => ({
    ...m,
    media_url: m.media_url ? (signed.get(m.media_url) ?? m.media_url) : m.media_url,
    shared_thumb: m.shared_thumb ? (signed.get(m.shared_thumb) ?? m.shared_thumb) : m.shared_thumb,
  }));
}

// ---- mutations --------------------------------------------------------------
/** Words for a chat that can't be started: under-18s message only people they follow and
 *  who follow them back (Ofcom ICU F1.4); under-18s and adults never message each other. */
export function messagingErrorText(e: unknown, fallback: string): string {
  const msg = (e as { message?: string } | null)?.message ?? '';
  if (msg.includes('teen_messages')) return 'You can message them once you follow each other.';
  if (msg.includes('not_allowed') || msg.includes('age_gate')) return 'You can’t message this account.';
  return fallback;
}

export async function startDirect(otherId: string): Promise<string> {
  const { data, error } = await supabase.rpc('start_direct', { _other: otherId });
  if (error) throw error;
  return data as string;
}
export async function createGroup(name: string, memberIds: string[]): Promise<string> {
  const { data, error } = await supabase.rpc('create_group', { _name: name, _members: memberIds });
  if (error) throw error;
  return data as string;
}
export async function sendMessage(
  cid: string,
  opts: {
    body?: string;
    mediaUrl?: string;
    sharedPostId?: string;
    replyToId?: string;
    /** Duplicate-proof key: sending again with the same id returns the same message. */
    clientId?: string;
  },
): Promise<string> {
  const { data, error } = await supabase.rpc('send_message', {
    _cid: cid,
    _body: opts.body ?? null,
    _media_url: opts.mediaUrl ?? null,
    _shared_post_id: opts.sharedPostId ?? null,
    _reply_to_id: opts.replyToId ?? null,
    ...(opts.clientId ? { _client_id: opts.clientId } : {}),
  });
  if (error) throw error;
  awardMessageActivity(cid); // reward messaging (server-capped ~5/day)
  return data as string;
}
export async function respondToRequest(cid: string, accept: boolean): Promise<void> {
  const { error } = await supabase.rpc('respond_to_request', { _cid: cid, _accept: accept });
  if (error) throw error;
}
export async function markRead(cid: string): Promise<void> {
  await supabase.rpc('mark_conversation_read', { _cid: cid });
}
export async function setMuted(cid: string, muted: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_conversation_muted', { _cid: cid, _muted: muted });
  if (error) throw error;
}
export async function leaveConversation(cid: string): Promise<void> {
  const { error } = await supabase.rpc('leave_conversation', { _cid: cid });
  if (error) throw error;
}
export async function addGroupMember(cid: string, uid: string): Promise<void> {
  const { error } = await supabase.rpc('add_group_member', { _cid: cid, _uid: uid });
  if (error) throw error;
}
export async function removeGroupMember(cid: string, uid: string): Promise<void> {
  const { error } = await supabase.rpc('remove_group_member', { _cid: cid, _uid: uid });
  if (error) throw error;
}
export async function deleteMessage(mid: string): Promise<void> {
  const { error } = await supabase.rpc('delete_message', { _mid: mid });
  if (error) throw error;
}
export async function reportMessage(mid: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('report_message', { _mid: mid, _reason: reason });
  if (error) throw error;
}
export async function reportConversation(cid: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('report_conversation', { _cid: cid, _reason: reason });
  if (error) throw error;
}

// ---- conversation details ---------------------------------------------------
export type SharedMedia = { message_id: string; media_url: string; created_at: string };
export type SharedGroup = { id: string; name: string | null; avatar_url: string | null; member_count: number };

/** All images shared in a conversation, newest first (signed for display). */
export async function getConversationMedia(cid: string): Promise<SharedMedia[]> {
  const { data, error } = await supabase.rpc('get_conversation_media', { _cid: cid });
  if (error) throw error;
  const rows = (data ?? []) as SharedMedia[];
  const paths = rows.map((r) => r.media_url).filter((u) => isStoragePath(u));
  if (paths.length === 0) return rows;
  const signed = await signMediaPaths(paths);
  return rows.map((r) => ({ ...r, media_url: signed.get(r.media_url) ?? r.media_url }));
}

/** Group conversations that the caller and `otherId` are both in. */
export async function getSharedGroups(otherId: string): Promise<SharedGroup[]> {
  const { data, error } = await supabase.rpc('get_shared_groups', { _other: otherId });
  if (error) throw error;
  return (data ?? []) as SharedGroup[];
}

// ---- realtime ---------------------------------------------------------------
/**
 * Subscribe-status callback that calls `onRejoin` every time the channel joins again
 * after its first join. The phone drops the realtime socket in the background (or on a
 * weak signal); the client rejoins on its own, but events sent while it was away are
 * never replayed — so a screen must re-fetch to catch up.
 */
function rejoinWatcher(onRejoin?: () => void) {
  let joined = false;
  return (status: string) => {
    if (status !== 'SUBSCRIBED') return;
    if (joined) onRejoin?.();
    joined = true;
  };
}

/** Calls `cb` whenever the app comes back to the foreground. Returns an unsubscribe. */
export function onAppForeground(cb: () => void): () => void {
  let last: AppStateStatus = AppState.currentState;
  const sub = AppState.addEventListener('change', (next) => {
    if (last !== 'active' && next === 'active') cb();
    last = next;
  });
  return () => sub.remove();
}
/**
 * Subscribe to a thread: new/edited messages, read-position (member) changes, and
 * ephemeral typing broadcasts. Returns an unsubscribe + a typing sender bound to
 * the same channel. RLS applies to postgres_changes, so only members receive rows.
 */
export function subscribeToThread(
  cid: string,
  handlers: {
    onMessage: (row: { id: string }) => void;
    onMemberChange: () => void;
    onTyping: (payload: { userId: string; handle: string }) => void;
    /** The live connection came back after a drop — re-fetch to catch up. */
    onResync?: () => void;
  },
): { unsubscribe: () => void; sendTyping: (userId: string, handle: string) => void } {
  // Row changes: a channel of our own (unique topic). The realtime client hands back the
  // existing channel for a topic it already has, and adding postgres_changes handlers to
  // an already-subscribed channel throws — which crashed the app whenever the same chat
  // was opened twice (e.g. tapping its notification while it was already open).
  const rows = supabase.channel(uniqueChannel(`conv-rows:${cid}`));
  rows
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `conversation_id=eq.${cid}` }, (p) => handlers.onMessage(p.new as { id: string }))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: `conversation_id=eq.${cid}` }, (p) => handlers.onMessage(p.new as { id: string }))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversation_members', filter: `conversation_id=eq.${cid}` }, () => handlers.onMemberChange())
    .subscribe(rejoinWatcher(handlers.onResync));

  // Typing: must share the topic every member uses. If this chat is already open further
  // down the stack, reuse its channel for sending (that screen keeps the indicator).
  const typingTopic = `conv:${cid}`;
  const existing = supabase.getChannels().find((c) => c.topic === `realtime:${typingTopic}`);
  const typing =
    existing ??
    supabase
      .channel(typingTopic, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'typing' }, ({ payload }) =>
        handlers.onTyping(payload as { userId: string; handle: string }),
      )
      .subscribe();
  const ownsTyping = !existing;

  return {
    unsubscribe: () => {
      void supabase.removeChannel(rows);
      if (ownsTyping) void supabase.removeChannel(typing);
    },
    sendTyping: (userId, handle) => {
      void typing.send({ type: 'broadcast', event: 'typing', payload: { userId, handle } });
    },
  };
}

/** Refresh the inbox when any message lands in one of my conversations (RLS-filtered). */
export type MessageReaction = { message_id: string; user_id: string; emoji: string };

/** All emoji reactions for a conversation's messages (member-gated). */
export async function getMessageReactions(cid: string): Promise<MessageReaction[]> {
  const { data, error } = await supabase.rpc('get_message_reactions', { _cid: cid });
  if (error) throw error;
  return (data ?? []) as MessageReaction[];
}

/** Set/change your reaction on a message; empty emoji clears it. */
export async function reactToMessage(messageId: string, emoji: string): Promise<void> {
  const { error } = await supabase.rpc('react_to_message', { _message_id: messageId, _emoji: emoji });
  if (error) throw error;
}

// Each subscriber gets a UNIQUE channel topic. Supabase realtime rejects adding
// postgres_changes handlers to an already-subscribed topic, so two subscribers
// sharing a hardcoded name (e.g. the inbox badge + the Messages screen) would throw
// "cannot add postgres_changes callbacks after subscribe()". A per-call suffix avoids that.
let channelSeq = 0;
const uniqueChannel = (base: string) => `${base}:${(channelSeq += 1)}`;

/** Realtime: fire on any reaction change (INSERT/UPDATE/DELETE). */
export function subscribeToReactions(onChange: () => void): () => void {
  const channel = supabase
    .channel(uniqueChannel('reactions'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reactions' }, () => onChange())
    .subscribe();
  return () => {
    void supabase.removeChannel(channel);
  };
}

/** Archive or unarchive a conversation for me (hidden from the main inbox). */
export async function setConversationArchived(cid: string, archived: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_conversation_archived', { _cid: cid, _archived: archived });
  if (error) throw error;
}

/** Mark a conversation unread (rewinds my read cursor to before the last message). */
export async function markConversationUnread(cid: string): Promise<void> {
  const { error } = await supabase.rpc('mark_conversation_unread', { _cid: cid });
  if (error) throw error;
}

/** Pin/unpin a conversation to the top of my inbox. */
export async function setConversationPinned(cid: string, pinned: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_conversation_pinned', { _cid: cid, _pinned: pinned });
  if (error) throw error;
}

/** What happened: a message arrived, or one was deleted (which may leave nothing unread). */
export type InboxNews = 'message' | 'deleted';

export function subscribeToInbox(onChange: (news: InboxNews) => void): () => void {
  // Trailing debounce: the handler refetches the whole inbox, and a busy group chat
  // delivers one INSERT per message — collapse a burst into a single refetch.
  let timer: ReturnType<typeof setTimeout> | null = null;
  let arrived = false;
  const soon = (news: InboxNews) => {
    arrived ||= news === 'message';
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const what: InboxNews = arrived ? 'message' : 'deleted';
      arrived = false;
      onChange(what);
    }, 2500);
  };
  const channel = supabase
    .channel(uniqueChannel('inbox'))
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, () => soon('message'))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (change) => {
      if ((change.new as { deleted_at?: string | null }).deleted_at) soon('deleted');
    })
    // Back after a dropped connection: anything that landed meanwhile was missed.
    .subscribe(rejoinWatcher(() => onChange('message')));
  return () => {
    if (timer) clearTimeout(timer);
    void supabase.removeChannel(channel);
  };
}
