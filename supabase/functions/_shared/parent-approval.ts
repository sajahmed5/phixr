// Helpers for the parent-approval Edge Function: the private link, its hash, the email,
// and checking what the parent's web page sends. Kept here so they can be tested.

export const RELATIONS = ['mother', 'father', 'parent', 'step_parent', 'guardian', 'grandparent', 'carer'] as const;
export type Relation = (typeof RELATIONS)[number];

/** A fresh private link token: 32 random bytes, URL-safe. Never stored — only its hash. */
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** SHA-256 of the token, as hex. This is what the database keeps. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Tokens we hand out are exactly 43 URL-safe characters; anything else is refused early. */
export function looksLikeToken(t: unknown): t is string {
  return typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);
}

export function looksLikeEmail(e: string): boolean {
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
}

const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

/** The email to the parent. The teen's name is their own words, so it's escaped in the HTML. */
export function parentEmail(o: { childName: string; childHandle: string; link: string; purpose?: 'public' | 'join' }) {
  const who = `${o.childName} (@${o.childHandle})`;
  const join = o.purpose === 'join';
  const subject = join ? 'Your child asked to join Phixr' : 'Your child asked to make their Phixr account public';
  const why = join
    ? [
        'Where your child lives, a parent or guardian needs to agree before they can use Phixr.',
        'Until you do, their account is hidden and they can’t post or message. Teen accounts are',
        'private by default, and adults can’t message them.',
      ]
    : [
        'Where your child lives, Phixr accounts at their age stay private unless a parent or guardian',
        'agrees. If you agree, people who don’t follow them will be able to see their posts. Adults',
        'still can’t message them.',
      ];
  const text = [
    join ? `${who} has asked you to let them have a Phixr account.` : `${who} has asked you to let their Phixr account be public.`,
    '',
    ...why,
    '',
    `To allow or decline, open this link (it works for 7 days): ${o.link}`,
    '',
    'You can change your mind at any time with the same link.',
    'If you don’t know who this is, you can ignore this email.',
  ].join('\n');
  const html = `<p>${escapeHtml(who)} has asked you to let ${join ? 'them have a Phixr account' : 'their Phixr account be public'}.</p>
<p>${why.join(' ')}</p>
<p><a href="${escapeHtml(o.link)}">Allow or decline</a> (the link works for 7 days).</p>
<p>You can change your mind at any time with the same link. If you don’t know who this is, you can
ignore this email.</p>`;
  return { subject, text, html };
}

export type Decision = {
  approve: boolean;
  name: string;
  relation: Relation | null;
  email: string;
  dob: string | null; // YYYY-MM-DD
  confirmed: boolean;
};

/** Reads the web page's answer. Returns null when it's malformed; the database checks the rest. */
export function readDecision(body: Record<string, unknown>): Decision | null {
  if (typeof body.approve !== 'boolean') return null;
  const relation = RELATIONS.includes(body.relation as Relation) ? (body.relation as Relation) : null;
  const dob = typeof body.dob === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dob) ? body.dob : null;
  return {
    approve: body.approve,
    name: typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '',
    relation,
    email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
    dob,
    confirmed: body.confirmed === true,
  };
}
