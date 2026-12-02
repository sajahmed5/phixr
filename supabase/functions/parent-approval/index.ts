// ============================================================================
// parent-approval — an under-16 asks a parent by email; the parent answers on
// joinphixr.com/parent (20261202120000_parent_approval).
//
//   POST { action: 'request', email }          signed-in under-16 → { ok: true }
//   POST { action: 'view', token }             the parent's page  → { status, expired, child_* }
//   POST { action: 'decide', token, approve, name, relation, email, dob, confirmed }
//                                              → { result: 'approved' | 'declined' | 'closed' }
//   POST { action: 'withdraw', token }         → { ok: boolean }
//
// The private link goes only to the parent's inbox: the teen never sees it, and the
// database keeps only its SHA-256. Email is sent with Resend (Supabase blocks the
// usual SMTP ports). Fails closed: with no RESEND_API_KEY nothing is sent and the
// request is cancelled.
// ============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { hashToken, looksLikeEmail, looksLikeToken, newToken, parentEmail, readDecision } from '../_shared/parent-approval.ts';
import { reportError, withSentry } from '../_shared/sentry.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'content-type': 'application/json' } });

// The database's own words for a refusal (after "parent_approval: "), safe to show.
function refusal(e: { message?: string } | null): string | null {
  const m = /parent_approval: (.+)$/.exec(e?.message ?? '');
  return m ? m[1] : null;
}

async function sendMail(to: string, mail: { subject: string; text: string; html: string }): Promise<boolean> {
  const key = Deno.env.get('RESEND_API_KEY') ?? '';
  if (!key) return false;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: Deno.env.get('PARENT_MAIL_FROM') ?? 'Phixr <support@joinphixr.com>',
      to: [to],
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    }),
  });
  if (!res.ok) reportError(new Error(`resend ${res.status}: ${await res.text()}`), { fn: 'parent-approval' });
  return res.ok;
}

Deno.serve(withSentry('parent-approval', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  const url = Deno.env.get('SUPABASE_URL')!;
  const svc = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  // ---- The teen asks ----
  if (body.action === 'request') {
    const auth = req.headers.get('Authorization') ?? '';
    if (!auth.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401);
    const { data: who } = await svc.auth.getUser(auth.slice(7));
    const child = who?.user;
    if (!child) return json({ error: 'unauthorized' }, 401);
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!looksLikeEmail(email)) return json({ error: 'Enter your parent’s email address.' }, 400);

    const token = newToken();
    const { data: made, error } = await svc.rpc('parent_email_request', {
      _child: child.id,
      _email: email,
      _token_hash: await hashToken(token),
    });
    if (error) {
      const why = refusal(error);
      if (!why) reportError(error, { fn: 'parent-approval' });
      return json({ error: why ?? 'failed' }, why ? 400 : 500);
    }
    const me = (made as { id: string; child_handle: string; child_name: string }[] | null)?.[0];
    if (!me) return json({ error: 'failed' }, 500);
    const base = Deno.env.get('PARENT_LINK_BASE') ?? 'https://joinphixr.com/parent';
    const sent = await sendMail(
      email,
      parentEmail({
        childName: me.child_name,
        childHandle: me.child_handle,
        link: `${base}?t=${token}`,
      }),
    );
    if (!sent) {
      await svc.rpc('parent_email_cancel', { _id: me.id });
      return json({ error: 'We couldn’t send the email just now. Try again later.' }, 503);
    }
    return json({ ok: true });
  }

  // ---- The parent's page ----
  if (!looksLikeToken(body.token)) return json({ error: 'This link isn’t valid.' }, 400);
  const tokenHash = await hashToken(body.token);

  if (body.action === 'view') {
    const { data, error } = await svc.rpc('parent_email_view', { _token_hash: tokenHash });
    if (error) {
      reportError(error, { fn: 'parent-approval' });
      return json({ error: 'failed' }, 500);
    }
    const row = (data as Record<string, unknown>[] | null)?.[0];
    if (!row) return json({ error: 'This link isn’t valid.' }, 404);
    return json(row);
  }

  if (body.action === 'decide') {
    const d = readDecision(body);
    if (!d) return json({ error: 'bad_request' }, 400);
    const { data, error } = await svc.rpc('parent_email_decide', {
      _token_hash: tokenHash,
      _approve: d.approve,
      _name: d.name,
      _relation: d.relation,
      _email: d.email,
      _dob: d.dob,
      _confirmed: d.confirmed,
    });
    if (error) {
      const why = refusal(error);
      if (!why) reportError(error, { fn: 'parent-approval' });
      return json({ error: why ?? 'failed' }, why ? 400 : 500);
    }
    return json({ result: data });
  }

  if (body.action === 'withdraw') {
    const { data, error } = await svc.rpc('parent_email_withdraw', { _token_hash: tokenHash });
    if (error) {
      reportError(error, { fn: 'parent-approval' });
      return json({ error: 'failed' }, 500);
    }
    return json({ ok: data === true });
  }

  return json({ error: 'bad_request' }, 400);
}));
