// Two-step login: a session that only has the password must enter its code first. The
// database checks this for every request; functions that act with the service role check
// it here. `factors` comes from getUser(), and `aal` from the caller's own (verified) token.
type Factor = { status?: string };

export function needsTwoStep(token: string, user: { factors?: Factor[] | null }): boolean {
  if (!(user.factors ?? []).some((f) => f.status === 'verified')) return false;
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '='))) as { aal?: string };
    return claims.aal !== 'aal2';
  } catch {
    return true;
  }
}
