// Stripe helpers shared by sponsor-checkout and stripe-webhook.
//
// Webhook signatures follow Stripe's documented scheme: the Stripe-Signature header
// carries `t=<unix seconds>` and one or more `v1=<hex>` values; each v1 is
// HMAC-SHA256(secret, `${t}.${rawBody}`). We FAIL CLOSED: no secret, no header, a stale
// timestamp or no matching signature all mean "not from Stripe". Comparisons are
// constant-time (secretMatches).
import { secretMatches } from './secret.ts';

/** How old a webhook may be before it's refused (Stripe's own default is 5 minutes). */
export const STRIPE_TOLERANCE_SECONDS = 300;

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
}

/** True only for a genuine, fresh Stripe webhook. */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null | undefined,
  secret: string | null | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  tolerance = STRIPE_TOLERANCE_SECONDS,
): Promise<boolean> {
  if (!secret || !header) return false;
  let t: number | null = null;
  const sigs: string[] = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2).map((s) => s?.trim());
    if (k === 't' && v && /^\d+$/.test(v)) t = Number(v);
    else if (k === 'v1' && v) sigs.push(v);
  }
  if (t === null || sigs.length === 0) return false;
  if (Math.abs(nowSeconds - t) > tolerance) return false;
  const expected = await hmacSha256Hex(secret, `${t}.${rawBody}`);
  let ok = false;
  for (const s of sigs) ok = secretMatches(expected, s) || ok; // check every one: no early exit
  return ok;
}

/** Stripe's API takes form-encoded bodies with bracketed keys. */
export function formEncode(params: Record<string, string | number>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
}
