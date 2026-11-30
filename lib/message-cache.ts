import type { Conversation, ConversationDetail, Message } from '@/lib/messages';
import { getPrivate, setPrivate } from '@/lib/private-store';

/**
 * Last-seen copies of the inbox and of each open chat, so they still open with no
 * signal (and new messages can be written — they wait in the outbox). Per account, never
 * shared between accounts on the same phone, and encrypted (lib/private-store.ts). Only the
 * most recent page is kept.
 */

const THREAD_KEEP = 30;

const threadKey = (uid: string, cid: string) => `thread-cache:${uid}:${cid}`;
const inboxKey = (uid: string) => `inbox-cache:${uid}`;

export async function saveThread(
  uid: string,
  cid: string,
  detail: ConversationDetail | null,
  messages: Message[],
): Promise<void> {
  try {
    await setPrivate(threadKey(uid, cid), { detail, messages: messages.slice(0, THREAD_KEEP) });
  } catch {
    // best effort
  }
}

export async function loadThread(
  uid: string,
  cid: string,
): Promise<{ detail: ConversationDetail | null; messages: Message[] } | null> {
  try {
    return await getPrivate<{ detail: ConversationDetail | null; messages: Message[] }>(threadKey(uid, cid));
  } catch {
    return null;
  }
}

export async function saveInbox(uid: string, conversations: Conversation[]): Promise<void> {
  try {
    await setPrivate(inboxKey(uid), conversations);
  } catch {
    // best effort
  }
}

export async function loadInbox(uid: string): Promise<Conversation[] | null> {
  try {
    return await getPrivate<Conversation[]>(inboxKey(uid));
  } catch {
    return null;
  }
}
