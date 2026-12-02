/**
 * @mentions in captions, comments and messages. An @ only starts a mention at the start of
 * a word, so the "@gmail" in an email address stays plain text. The server's own check
 * (public.notify_mentions) follows the same rule.
 */
const MENTION_RE = /(^|[^A-Za-z0-9_.+@-])@([A-Za-z0-9_]{3,30})(?![A-Za-z0-9_])/g;

export type TextPart = { text: string; handle?: string };

/** The text in order, with each mention as its own part. Joined back, it's the same text. */
export function splitMentions(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(MENTION_RE)) {
    const at = (m.index ?? 0) + m[1].length;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push({ text: `@${m[2]}`, handle: m[2].toLowerCase() });
    last = at + 1 + m[2].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** The "@word" being typed at the cursor: where its @ is, where the word ends, and the letters so far. */
export type MentionDraft = { start: number; end: number; query: string };

const HANDLE_CHAR = /[A-Za-z0-9_]/;
// Same rule as MENTION_RE: an @ only starts a mention at the start of a word.
const BEFORE_AT = /[A-Za-z0-9_.+@-]/;

/**
 * The mention being typed at `cursor`, or null when the cursor isn't in one. "@" on its
 * own counts (query ""), so the list can show as soon as the @ is typed. Inside an email
 * address, or after a space, it's null.
 */
export function mentionAtCursor(text: string, cursor: number): MentionDraft | null {
  const at = Math.max(0, Math.min(cursor, text.length));
  let i = at;
  while (i > 0 && HANDLE_CHAR.test(text[i - 1])) i -= 1;
  if (i === 0 || text[i - 1] !== '@') return null;
  const start = i - 1;
  if (start > 0 && BEFORE_AT.test(text[start - 1])) return null;
  if (at - i > 30) return null;
  let end = at;
  while (end < text.length && HANDLE_CHAR.test(text[end])) end += 1;
  return { start, end, query: text.slice(i, at) };
}

/** Puts "@handle " in place of the mention being typed. Returns the new text and where the cursor goes. */
export function insertMention(
  text: string,
  draft: MentionDraft,
  handle: string,
): { text: string; cursor: number } {
  const after = text.slice(draft.end);
  const tag = `@${handle}` + (after.startsWith(' ') ? '' : ' ');
  return { text: text.slice(0, draft.start) + tag + after, cursor: draft.start + tag.length + (after.startsWith(' ') ? 1 : 0) };
}
