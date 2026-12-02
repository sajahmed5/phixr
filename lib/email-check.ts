/** What Phixr's server last said about one person's email (20261202070000_own_email_check). */
export type EmailCheck = { uid: string; email: string; ok: boolean };

/**
 * Whether to treat the signed-in person's email as confirmed.
 *
 * - Nobody signed in, or nothing known yet for this person: yes, so nobody is nagged
 *   before the server has answered.
 * - The person's address has changed since the server last answered: no. A new address
 *   always waits for its own link (the server starts a new wait on every change), and
 *   saying "no" straight away keeps the "Change email" sheet on screen while the new
 *   answer is fetched.
 * - Otherwise: whatever the server said.
 */
export function emailLooksConfirmed(
  user: { id: string; email?: string | null } | null | undefined,
  check: EmailCheck | null,
): boolean {
  if (!user || !check || check.uid !== user.id) return true;
  return check.email === (user.email ?? '') && check.ok;
}
