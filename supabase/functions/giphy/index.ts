// ============================================================================
// giphy — GIF search for the editor's GIF tab (Saj, 2026-11-29).
//
// POST { q?: string, offset?: number, platform?: 'ios' | 'android' } with the user's JWT.
//   q empty → trending; otherwise search. 24 results per page.
//
// The GIPHY API keys stay SERVER-SIDE: GIPHY_API_KEY_IOS / GIPHY_API_KEY_ANDROID (one
// GIPHY app per platform, each with its own hourly allowance), GIPHY_API_KEY as fallback. Results are
// rating-limited: PG for adults, G for under-18 accounts (profiles.age_band).
// Only what the app draws is returned: id, title, an animated WebP/GIF url
// (GIPHY's 200px-wide rendition) and its size — no tracking fields.
//
// GIPHY's beta keys allow ~100 calls an hour for the whole app, so responses
// are cached per isolate (trending 10 min, searches 1 h) and each user is held
// to SEARCHES_PER_HOUR. Terms of use: the app shows "Powered by GIPHY".
// ============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { withSentry } from '../_shared/sentry.ts';

const KEYS: Record<string, string> = {
  ios: Deno.env.get('GIPHY_API_KEY_IOS') ?? '',
  android: Deno.env.get('GIPHY_API_KEY_ANDROID') ?? '',
};
const FALLBACK_KEY = Deno.env.get('GIPHY_API_KEY') ?? KEYS.ios ?? KEYS.android ?? '';
const keyFor = (platform: unknown) =>
  (typeof platform === 'string' && KEYS[platform]) || FALLBACK_KEY || KEYS.ios || KEYS.android;
const SEARCHES_PER_HOUR = Number(Deno.env.get('GIPHY_SEARCHES_PER_HOUR') ?? 60);
const PAGE = 24;
const TRENDING_TTL_MS = 10 * 60 * 1000;
const SEARCH_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE = 500;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'content-type': 'application/json' } });

export type Gif = { id: string; title: string; url: string; width: number; height: number };

const cache = new Map<string, { at: number; ttl: number; gifs: Gif[] }>();
const calls = new Map<string, number[]>(); // user → recent call times (this isolate)

function allowed(uid: string): boolean {
  const now = Date.now();
  const recent = (calls.get(uid) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= SEARCHES_PER_HOUR) {
    calls.set(uid, recent);
    return false;
  }
  recent.push(now);
  calls.set(uid, recent);
  return true;
}

// deno-lint-ignore no-explicit-any
function toGif(d: any): Gif | null {
  const r = d?.images?.fixed_width;
  const url = r?.webp || r?.url;
  const width = Number(r?.width);
  const height = Number(r?.height);
  if (!d?.id || !url || !width || !height) return null;
  return { id: String(d.id), title: String(d.title ?? '').slice(0, 80), url: String(url), width, height };
}

Deno.serve(withSentry('giphy', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const auth = req.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401);
  const uclient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const { data: userData } = await uclient.auth.getUser();
  const uid = userData?.user?.id;
  if (!uid) return json({ error: 'unauthorized' }, 401);

  let body: { q?: unknown; offset?: unknown; platform?: unknown };
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const q = typeof body.q === 'string' ? body.q.trim().slice(0, 50) : '';
  const offset = Math.max(0, Math.min(Number(body.offset) || 0, 480));
  const key = keyFor(body.platform);
  if (!key) return json({ error: 'giphy_not_configured' }, 501);

  // Under-18 accounts only ever see G-rated GIFs.
  // Own row only; age isn't readable from the table. If it can't be read, stay G-rated.
  const { data: prof } = await uclient.rpc('get_my_profile');
  const rating = (prof as { age_band?: string } | null)?.age_band === 'adult' ? 'pg' : 'g';

  const cacheKey = `${rating}|${q.toLowerCase()}|${offset}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < hit.ttl) return json({ gifs: hit.gifs, cached: true });

  if (!allowed(uid)) return json({ error: 'rate_limited' }, 429);

  const params = new URLSearchParams({
    api_key: key,
    limit: String(PAGE),
    offset: String(offset),
    rating,
    bundle: 'messaging_non_clips',
  });
  if (q) {
    params.set('q', q);
    params.set('lang', 'en');
  }
  const endpoint = q ? 'search' : 'trending';
  const res = await fetch(`https://api.giphy.com/v1/gifs/${endpoint}?${params}`);
  if (res.status === 429) return json({ error: 'giphy_busy' }, 503);
  if (!res.ok) return json({ error: `giphy_${res.status}` }, 502);
  const payload = await res.json();
  const gifs = ((payload?.data ?? []) as unknown[]).map(toGif).filter((g): g is Gif => !!g);

  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
  cache.set(cacheKey, { at: Date.now(), ttl: q ? SEARCH_TTL_MS : TRENDING_TTL_MS, gifs });
  return json({ gifs });
}));
