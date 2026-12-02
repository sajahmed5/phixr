// ============================================================================
// parent-approval — an under-16 asks a parent by email; the parent answers on
// joinphixr.com/parent (20261202120000_parent_approval).
//
//   POST { action: 'request', email, purpose }  signed-in teen → { ok: true }
//        purpose 'public' (go public) or 'join' (a waiting account; 20261202140000)
//   POST { action: 'view', token }             the parent's page  → { status, expired, child_* }
//   POST { action: 'decide', token, approve, name, relation, email, dob, confirmed }
//                                              → { result: 'approved' | 'declined' | 'closed' }
//   POST { action: 'withdraw', token }         → { ok: boolean }
//   POST { action: 'delete', token }           the parent deletes their child's account ('join' only)
//   POST { action: 'delete', approval_id }     same, signed in as the parent who was asked
//
// The private link goes only to the parent's inbox: the teen never sees it, and the
// database keeps only its SHA-256. Email is sent with Resend (Supabase blocks the
// usual SMTP ports). Fails closed: with no RESEND_API_KEY nothing is sent and the
// request is cancelled.
// ============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { hashToken, looksLikeEmail, looksLikeToken, newToken, parentEmail, readDecision } from '../_shared/parent-approval.ts';
import { eraseUser } from '../_shared/erase.ts';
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

    const purpose = body.purpose === 'join' ? 'join' : 'public';
    const token = newToken();
    const { data: made, error } = await svc.rpc('parent_email_request', {
      _child: child.id,
      _email: email,
      _token_hash: await hashToken(token),
      _purpose: purpose,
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
        purpose,
      }),
    );
    if (!sent) {
      await svc.rpc('parent_email_cancel', { _id: me.id });
      return json({ error: 'We couldn’t send the email just now. Try again later.' }, 503);
    }
    return json({ ok: true });
  }

  // ---- A parent signed in to Phixr deletes their child's account ----
  if (body.action === 'delete' && typeof body.approval_id === 'string') {
    const auth = req.headers.get('Authorization') ?? '';
    const { data: who } = auth.startsWith('Bearer ') ? await svc.auth.getUser(auth.slice(7)) : { data: null };
    const parent = who?.user;
    if (!parent) return json({ error: 'unauthorized' }, 401);
    return await deleteChild(svc, null, body.approval_id, parent.id);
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

  if (body.action === 'delete') return await deleteChild(svc, tokenHash, null, null);

  return json({ error: 'bad_request' }, 400);
}));

// Only an account the parent was asked to agree to (purpose 'join'). Same full erase as
// deleting your own account: storage first, then the account and everything in it.
async function deleteChild(
  svc: ReturnType<typeof createClient>,
  tokenHash: string | null,
  approvalId: string | null,
  parentId: string | null,
): Promise<Response> {
  const { data: child, error } = await svc.rpc('parent_delete_target', {
    _token_hash: tokenHash,
    _approval_id: approvalId,
    _parent: parentId,
  });
  if (error) {
    reportError(error, { fn: 'parent-approval' });
    return json({ error: 'failed' }, 500);
  }
  if (!child) return json({ error: 'This account can’t be deleted from here.' }, 404);
  try {
    await eraseUser(svc, child as string);
    return json({ ok: true });
  } catch (e) {
    reportError(e, { fn: 'parent-approval' });
    return json({ error: 'We couldn’t delete the account just now. Try again later.' }, 500);
  }
}
