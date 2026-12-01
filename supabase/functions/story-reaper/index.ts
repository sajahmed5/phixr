// ============================================================================
// story-reaper — deletes expired stories AND their media so nothing is orphaned, and
// proof files (business and tick checks) whose time is up.
// Called by pg_cron via pg_net (see dispatch_story_reaper). Verifies the shared
// webhook secret, then, with the service role: collects expired stories' object
// keys, removes them from the 'media' bucket, and deletes the rows.
// ============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { r2Delete } from '../_shared/r2.ts';
import { secretMatches } from '../_shared/secret.ts';
import { withSentry } from '../_shared/sentry.ts';

const SECRET = Deno.env.get('PUSH_WEBHOOK_SECRET') ?? '';

Deno.serve(withSentry('story-reaper', async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!secretMatches(SECRET, req.headers.get('x-webhook-secret'))) return json({ error: 'unauthorized' }, 401);

  const svc = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  // 0. proof videos and documents whose time is up (30 days after the decision, 90 if
  //    disputed). Marked deleted only once storage says they're gone.
  const { data: due, error: dueErr } = await svc.rpc('proof_due', { _limit: 200 });
  if (dueErr) console.error('[story-reaper] proof due:', dueErr.message);
  const dueRows = (due ?? []) as { id: string; path: string }[];
  if (dueRows.length) {
    const { error: rmErr } = await svc.storage.from('proof').remove(dueRows.map((r) => r.path));
    if (rmErr) console.error('[story-reaper] proof remove:', rmErr.message);
    else {
      const { error: markErr } = await svc.rpc('proof_deleted', { _ids: dueRows.map((r) => r.id) });
      if (markErr) console.error('[story-reaper] proof mark:', markErr.message);
    }
  }

  // 1. find expired stories + their object keys
  const { data: expired, error } = await svc
    .from('stories')
    .select('id, media_url, thumbnail_url')
    .lte('expires_at', new Date().toISOString())
    .limit(1000);
  if (error) return json({ error: error.message }, 500);
  if (!expired || expired.length === 0) return json({ deleted: 0 });

  // 2. remove media from storage (dedupe keys; ignore already-gone).
  //    Part 12C: media snapshotted into a story highlight must SURVIVE the
  //    story's expiry — exclude any key a highlight item references.
  const candidate = [...new Set(expired.flatMap((s) => [s.media_url, s.thumbnail_url].filter(Boolean)))] as string[];
  const { data: kept } = await svc
    .from('story_highlight_items')
    .select('media_url, thumbnail_url')
    .in('media_url', candidate);
  const keep = new Set((kept ?? []).flatMap((k) => [k.media_url, k.thumbnail_url].filter(Boolean)));
  const keys = candidate.filter((k) => !keep.has(k));
  if (keys.length) {
    const { error: rmErr } = await svc.storage.from('media').remove(keys);
    if (rmErr) console.error('[story-reaper] storage remove:', rmErr.message);
    await r2Delete(svc, keys);
  }

  // 3. delete the rows (cascade removes story_views)
  const ids = expired.map((s) => s.id);
  const { error: delErr } = await svc.from('stories').delete().in('id', ids);
  if (delErr) return json({ error: delErr.message }, 500);

  return json({ deleted: ids.length, media_removed: keys.length });
}));

function json(b: unknown, s = 200): Response {
  return new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
}
