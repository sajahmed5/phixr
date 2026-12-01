// ============================================================================
// fix-email — put a mistyped address right, before it's ever been confirmed.
//   POST { email } → { ok: true }
//
// Only for an account whose email isn't confirmed: a confirmed one changes it in Settings,
// where both addresses have to agree. 5 a day. The answer is the same whether or not the
// address is free, so this can't be used to find out who has an account.
// ============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { reportError, withSentry } from '../_shared/sentry.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'content-type': 'application/json' } });

Deno.serve(withSentry('fix-email', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401);

  let email = '';
  try {
    email = String(((await req.json()) as { email?: unknown }).email ?? '').trim().toLowerCase();
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: 'bad_email' }, 400);

  const url = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const asUser = createClient(url, anon, {
    auth: { persistSession: false },
    global: { headers: { Authorization: auth } },
  });
  const { data: who, error: whoErr } = await asUser.auth.getUser(auth.slice(7));
  const user = who?.user;
  if (whoErr || !user) return json({ error: 'unauthorized' }, 401);
  if (user.email_confirmed_at) return json({ error: 'already_confirmed' }, 409);
  if (user.email === email) return json({ ok: true });

  const { data: allowed, error: claimErr } = await asUser.rpc('claim_email_fix');
  if (claimErr) return json({ error: 'unauthorized' }, 401);
  if (!allowed) return json({ error: 'rate_limited' }, 429);

  const svc = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { error } = await svc.auth.admin.updateUserById(user.id, { email });
  if (error) {
    // Taken by another account: say nothing different.
    if (error.status === 422 || /registered|exists/i.test(error.message)) return json({ ok: true });
    reportError(error, { fn: 'fix-email' });
    return json({ error: 'failed' }, 500);
  }
  const { error: sendErr } = await createClient(url, anon, { auth: { persistSession: false } }).auth.resend({
    type: 'signup',
    email,
  });
  if (sendErr) reportError(sendErr, { fn: 'fix-email' });
  return json({ ok: true });
}));
