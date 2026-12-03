// Helpers for signing in with a username (handle-login).

/** Handles are 3–30 lowercase letters, numbers or underscores (lib/validation.ts). */
const HANDLE_RE = /^[a-z0-9_]{3,30}$/;

/** "@Saj " → "saj". Null when it can't be a handle at all. */
export function normaliseHandle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const h = raw.trim().replace(/^@/, '').toLowerCase();
  return HANDLE_RE.test(h) ? h : null;
}

/** The caller's internet address, as the platform's proxy reports it. */
export function clientIp(headers: Headers): string {
  const first = (headers.get('x-forwarded-for') ?? '').split(',')[0].trim();
  return first || headers.get('x-real-ip')?.trim() || 'unknown';
}

/**
 * Only the app's own reset page may be the link in a reset email. Supabase checks its own
 * allow-list too; this keeps anything odd from even being asked for.
 */
export function safeRedirect(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 300) return undefined;
  return /^(phixr|exp\+phixr|exp):\/\/[^\s]*reset-password$/.test(raw) ? raw : undefined;
}
