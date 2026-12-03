// ============================================================================
// handle-login — sign in, or ask for a password reset, with a username.
//   POST { action: 'sign_in', handle, password }      → { ok: true, access_token, refresh_token }
//   POST { action: 'reset', handle, redirect_to }     → { ok: true }
//   Anything that goes wrong                          → { ok: false, error: 'invalid' | 'rate_limited' | 'failed' }
//
// The account's email is looked up and used here on the server only: it is never sent
// back, so a username can't be turned into somebody's email address. A wrong username and
// a wrong password get the same answer. Wrong tries are counted in the database
// (handle_login_allowed / record_handle_login_attempt) because every sign-in reaches
// Supabase from this server, where its own per-person limits can't tell people apart.
// A reset always answers ok, whether or not the username exists.
// ============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { clientIp, normaliseHandle, safeRedirect } from '../_shared/login-id.ts';
import { reportError, withSentry } from '../_shared/sentry.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'content-type': 'application/json' } });
const fail = (error: 'invalid' | 'rate_limited' | 'failed') => json({ ok: false, error });

Deno.serve(withSentry('handle-login', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  const action = body.action;
  if (action !== 'sign_in' && action !== 'reset') return json({ error: 'bad_request' }, 400);
  const kind = action;

  const url = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const svc = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const ip = clientIp(req.headers);

  const handle = normaliseHandle(body.handle);
  if (!handle) return kind === 'reset' ? json({ ok: true }) : fail('invalid');

  const { data: allowed, error: limitErr } = await svc.rpc('handle_login_allowed', {
    _handle: handle,
    _ip: ip,
    _kind: kind,
  });
  if (limitErr) {
    reportError(limitErr, { fn: 'handle-login', step: 'limit' });
    return fail('failed');
  }
  if (!allowed) return fail('rate_limited');

  const note = async () => {
    const { error } = await svc.rpc('record_handle_login_attempt', { _handle: handle, _ip: ip, _kind: kind });
    if (error) reportError(error, { fn: 'handle-login', step: 'record' });
  };

  const { data: email, error: lookupErr } = await svc.rpc('email_for_handle', { _handle: handle });
  if (lookupErr) {
    reportError(lookupErr, { fn: 'handle-login', step: 'lookup' });
    return fail('failed');
  }

  // A plain client for the sign-in itself, so nothing here runs with more power than the
  // person would have signing in with their email.
  const auth = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } }).auth;

  if (kind === 'reset') {
    await note();
    if (typeof email === 'string' && email) {
      const redirectTo = safeRedirect(body.redirect_to);
      const { error } = await auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : undefined);
      if (error && error.status !== 429) reportError(error, { fn: 'handle-login', step: 'reset' });
    }
    return json({ ok: true });
  }

  const password = typeof body.password === 'string' ? body.password : '';
  if (!password || password.length > 200) return fail('invalid');
  if (typeof email !== 'string' || !email) {
    await note();
    return fail('invalid');
  }

  const { data, error } = await auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    if (error?.status === 429) return fail('rate_limited');
    if (error && error.status !== 400) reportError(error, { fn: 'handle-login', step: 'sign_in' });
    await note();
    return fail('invalid');
  }
  return json({ ok: true, access_token: data.session.access_token, refresh_token: data.session.refresh_token });
}));
