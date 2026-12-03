import { validateEmail, type FieldError } from '@/lib/validation';

/** What someone typed in the "Email or username" box. */
export type LoginId = { kind: 'email'; email: string } | { kind: 'handle'; handle: string };

const HANDLE_RE = /^[a-z0-9_]{3,30}$/;

/** An "@" after the first character means an email; anything else is a username (@ optional). */
export function parseLoginId(raw: string): LoginId {
  const v = raw.trim();
  if (v.indexOf('@') > 0) return { kind: 'email', email: v };
  return { kind: 'handle', handle: v.replace(/^@/, '').toLowerCase() };
}

export function validateLoginId(raw: string): FieldError {
  const v = raw.trim();
  if (!v) return 'Enter your email or username.';
  const id = parseLoginId(v);
  if (id.kind === 'email') return validateEmail(v);
  return HANDLE_RE.test(id.handle) ? null : 'Enter your email or username.';
}
