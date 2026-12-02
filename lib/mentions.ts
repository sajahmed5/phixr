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
