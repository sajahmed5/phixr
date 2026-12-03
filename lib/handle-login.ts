import { AuthError } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';

/**
 * Signing in with a username. The server (supabase/functions/handle-login) finds the
 * account's email and signs in there, so the email never comes to this phone; we only get
 * the session back and switch to it — exactly what an email sign-in does.
 */
type Answer =
  | { ok: true; access_token?: string; refresh_token?: string }
  | { ok: false; error: 'invalid' | 'rate_limited' | 'failed' };

const NO_CONNECTION = 'Couldn’t connect. Check your connection and try again.';

export async function signInWithHandle(handle: string, password: string): Promise<{ error: AuthError | null }> {
  const { data, error } = await supabase.functions.invoke('handle-login', {
    body: { action: 'sign_in', handle, password },
  });
  if (error) return { error: new AuthError(NO_CONNECTION) };
  const answer = data as Answer | null;
  if (!answer?.ok || !answer.access_token || !answer.refresh_token) {
    const code = answer && !answer.ok ? answer.error : 'failed';
    if (code === 'invalid') return { error: new AuthError('Invalid login credentials', 400) };
    if (code === 'rate_limited') {
      return { error: new AuthError('Too many tries. Wait 15 minutes, then try again.', 429) };
    }
    return { error: new AuthError('Something went wrong. Please try again.') };
  }
  const { error: setErr } = await supabase.auth.setSession({
    access_token: answer.access_token,
    refresh_token: answer.refresh_token,
  });
  return { error: setErr };
}

/** Asks for a reset email for a username. Says nothing about whether it exists. */
export async function sendResetForHandle(handle: string, redirectTo?: string): Promise<{ error: AuthError | null }> {
  const { data, error } = await supabase.functions.invoke('handle-login', {
    body: { action: 'reset', handle, redirect_to: redirectTo },
  });
  if (error) return { error: new AuthError(NO_CONNECTION) };
  const answer = data as Answer | null;
  if (answer && !answer.ok && answer.error === 'rate_limited') {
    return { error: new AuthError('Too many reset emails for that account. Try again in an hour.', 429) };
  }
  return { error: null };
}
