// Shared-secret checking for webhook-style functions. One rule everywhere:
// FAIL CLOSED. A secret that is unset or empty authorizes nothing, and the
// comparison is constant-time so how long a refusal takes says nothing about
// the secret. (Length is not hidden; secrets here are long and random.)

/**
 * True only when a secret is actually configured AND the caller presented
 * exactly it. `configured` is the server-side value (env var or DB config);
 * `presented` is what the request carried (header value, bearer token).
 */
export function secretMatches(
  configured: string | null | undefined,
  presented: string | null | undefined,
): boolean {
  if (!configured || !presented) return false;
  const enc = new TextEncoder();
  const a = enc.encode(configured);
  const b = enc.encode(presented);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
