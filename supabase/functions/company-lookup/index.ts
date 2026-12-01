// ============================================================================
// company-lookup — what Companies House says about a company number.
//   POST { number } → { status: 'found', number, name, company_status, closed_on, address }
//                   | { status: 'not_found', number }
//                   | { status: 'unavailable' }   (no key set, or Companies House is down)
//
// Business accounts only, 30 a day each. Answers are kept by number in company_lookups,
// which only this function writes, so staff see Companies House's words beside an
// application and never the applicant's.
//
// Key: COMPANIES_HOUSE_KEY (a REST key from developer.company-information.service.gov.uk).
// ============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { reportError, withSentry } from '../_shared/sentry.ts';

const KEY = Deno.env.get('COMPANIES_HOUSE_KEY') ?? '';
/** Found companies change rarely; a number that isn't there may be a day-old company. */
const FRESH_FOUND_MS = 24 * 60 * 60 * 1000;
const FRESH_MISSING_MS = 60 * 60 * 1000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'content-type': 'application/json' } });

/** Companies House pads numbers to eight: 4626258 is 04626258, SC1234 is SC001234. */
function eight(raw: unknown): string | null {
  const n = String(raw ?? '').replace(/\s/g, '').toUpperCase();
  const m = /^([A-Z]{0,2})([0-9]{1,8})([A-Z]?)$/.exec(n);
  if (!m) return null;
  const [, letters, digits, tail] = m;
  const room = 8 - letters.length - tail.length;
  if (digits.length > room) return null;
  return letters + digits.padStart(room, '0') + tail;
}

type Address = Record<string, string | undefined>;
const addressLine = (a: Address | undefined) =>
  a
    ? [a.care_of, a.po_box, a.premises, a.address_line_1, a.address_line_2, a.locality, a.region, a.postal_code]
        .map((x) => (x ?? '').trim())
        .filter(Boolean)
        .join(', ')
    : '';

type Row = { number: string; found: boolean; name: string; status: string; closed_on: string | null; address: string };
const say = (r: Row) =>
  r.found
    ? { status: 'found', number: r.number, name: r.name, company_status: r.status, closed_on: r.closed_on, address: r.address }
    : { status: 'not_found', number: r.number };

Deno.serve(withSentry('company-lookup', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401);

  let number: string | null = null;
  try {
    number = eight(((await req.json()) as { number?: unknown }).number);
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  if (!number) return json({ error: 'bad_number' }, 400);

  // As the caller, so the database's own checks (account, two-step, the daily limit) apply.
  const url = Deno.env.get('SUPABASE_URL')!;
  const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    auth: { persistSession: false },
    global: { headers: { Authorization: auth } },
  });
  const { data: allowed, error: claimErr } = await asUser.rpc('claim_company_lookup');
  if (claimErr) return json({ error: 'unauthorized' }, 401);
  if (!allowed) return json({ error: 'rate_limited' }, 429);

  const svc = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data: kept } = await svc
    .from('company_lookups')
    .select('number, found, name, status, closed_on, address, checked_at')
    .eq('number', number)
    .maybeSingle();
  if (kept && Date.now() - new Date(kept.checked_at).getTime() < (kept.found ? FRESH_FOUND_MS : FRESH_MISSING_MS)) {
    return json(say(kept as Row));
  }
  if (!KEY) return json({ status: 'unavailable' });

  let row: Row;
  try {
    const res = await fetch(`https://api.company-information.service.gov.uk/company/${number}`, {
      headers: { Authorization: `Basic ${btoa(`${KEY}:`)}` },
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 404) {
      row = { number, found: false, name: '', status: '', closed_on: null, address: '' };
    } else if (res.ok) {
      const c = (await res.json()) as {
        company_name?: string;
        company_status?: string;
        date_of_cessation?: string;
        registered_office_address?: Address;
      };
      row = {
        number,
        found: true,
        name: (c.company_name ?? '').trim(),
        status: c.company_status ?? '',
        closed_on: /^\d{4}-\d{2}-\d{2}$/.test(c.date_of_cessation ?? '') ? c.date_of_cessation! : null,
        address: addressLine(c.registered_office_address),
      };
    } else {
      if (res.status !== 429) reportError(new Error(`companies house ${res.status}`), { fn: 'company-lookup' });
      return json({ status: 'unavailable' });
    }
  } catch (e) {
    reportError(e, { fn: 'company-lookup' });
    return json({ status: 'unavailable' });
  }

  const { error: saveErr } = await svc.from('company_lookups').upsert({ ...row, checked_at: new Date().toISOString() });
  if (saveErr) reportError(saveErr, { fn: 'company-lookup' });
  return json(say(row));
}));
