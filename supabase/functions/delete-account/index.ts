// delete-account — full account erasure with NO orphaned storage.
//
// Deleting `auth.users` cascades every DB row (profiles → posts/comments/stories/
// messages/…), but storage objects are NOT cascaded — so this function first removes
// every object the user owns (keys are `{uid}/...`) from the media, media-staging,
// avatars, exports and proof buckets, THEN deletes the auth user.
//
// The `evidence` bucket is deliberately NOT touched: CSAM evidence copies are held under
// legal retention and are not user-erasable (spec §9).
//
// Two callers, one code path (so both erase identically):
//   - the user themselves, via their Authorization bearer token → deletes self;
//   - the admin dashboard, via the `x-admin-secret` header + `target_user_id` in the body.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { eraseUser } from '../_shared/erase.ts';
import { secretMatches } from '../_shared/secret.ts';
import { reportError, withSentry } from '../_shared/sentry.ts';
import { needsTwoStep } from '../_shared/two-step.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}

function service() {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

Deno.serve(
  withSentry('delete-account', async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const svc = service();

    // Resolve the target user id: admin (secret + target) or self (bearer token).
    let uid: string | null = null;
    const adminSecret = Deno.env.get('DELETE_ADMIN_SECRET');
    const providedSecret = req.headers.get('x-admin-secret');
    let isAdmin = false;

    if (secretMatches(adminSecret, providedSecret)) {
      isAdmin = true;
      const body = await req.json().catch(() => ({}));
      uid = typeof body.target_user_id === 'string' ? body.target_user_id : null;
    } else {
      const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
      if (!token) return json({ error: 'unauthorized' }, 401);
      const { data, error } = await svc.auth.getUser(token);
      if (error || !data.user) return json({ error: 'unauthorized' }, 401);
      if (needsTwoStep(token, data.user)) return json({ error: 'two_step_required' }, 403);
      uid = data.user.id;
    }
    if (!uid) return json({ error: 'no_target' }, 400);

    try {
      // Staff decisions are kept with who made them, so a staff account can't be deleted.
      // Say so before anything is removed.
      const [{ count: staff, error: staffErr }, { count: decisions, error: decErr }] = await Promise.all([
        svc.from('admin_users').select('user_id', { count: 'exact', head: true }).eq('user_id', uid),
        svc.from('admin_audit_log').select('id', { count: 'exact', head: true }).eq('admin_id', uid),
      ]);
      if (staffErr || decErr) throw new Error(`staff check: ${(staffErr ?? decErr)!.message}`);
      if ((staff ?? 0) > 0 || (decisions ?? 0) > 0) return json({ error: 'staff_account' }, 409);

      // Purge every owned storage object, then delete the auth user (cascades all DB rows).
      const deleted = await eraseUser(svc, uid);

      return json({ ok: true, user_id: uid, by: isAdmin ? 'admin' : 'self', storage_removed: deleted });
    } catch (e) {
      console.error('[delete-account] failed:', e);
      await reportError(e, { fn: 'delete-account' });
      return json({ error: 'delete_failed', message: String(e instanceof Error ? e.message : e) }, 500);
    }
  }),
);
