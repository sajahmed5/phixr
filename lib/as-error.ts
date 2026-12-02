/** Some native failures arrive as a plain object; keep whatever message they carry. */
export function asError(e: unknown, fallback: string): Error {
  if (e instanceof Error) return e;
  const msg = (e as { message?: unknown } | null)?.message;
  return new Error(typeof msg === 'string' && msg ? msg : fallback);
}
