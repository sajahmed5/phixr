// iap-validate — verifies a store purchase and creates the paid boost.
//
// The client NEVER creates a paid boost: it sends the store receipt here, we
// verify it with Apple / Google, then call create_boost_from_iap (service
// role; replay-protected by the transaction id). Until the store keys are
// configured (APPLE_SHARED_SECRET / GOOGLE_PLAY_SA_JSON env), the function
// answers 503 iap_not_configured and the app keeps the purchase UI hidden
// via the iap_enabled setting.
//
// Products (consumables, build 8): six impression packages, same IDs in both
// stores — phixr.boost.{mini,basic,standard,premium,business,maximum}.
//
// Promote on the map (3 December): four area products, one week each, bought with a
// quantity of 1-4 weeks — phixr.sponsor.{area1,area5,area10,area25}. The app first makes a
// pending order (create_sponsor_order); here we check the receipt is for that order's
// area and number of weeks, then fulfil_sponsor_order puts the spot live (once per
// store transaction).
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { verifyAppleTransaction } from '../_shared/apple-jws.ts';
import { withSentry } from '../_shared/sentry.ts';

const BUNDLE_ID = Deno.env.get('APPLE_BUNDLE_ID') ?? 'com.phixr.app';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}

/**
 * Test purchases (TestFlight sandbox, Google licence testers) cost nothing, so they only
 * count while the iap_allow_test_purchases setting is 1 - on for testing, off at launch.
 * Fails closed: no setting means test purchases are refused.
 */
// deno-lint-ignore no-explicit-any
async function testPurchasesAllowed(svc: any): Promise<boolean> {
  const { data } = await svc.from('platform_settings').select('value').eq('key', 'iap_allow_test_purchases').maybeSingle();
  return Number(data?.value ?? 0) >= 1;
}

const PRODUCT_IMPRESSIONS: Record<string, number> = {
  'phixr.boost.mini': 1000,
  'phixr.boost.basic': 2000,
  'phixr.boost.standard': 5000,
  'phixr.boost.premium': 10000,
  'phixr.boost.business': 25000,
  'phixr.boost.maximum': 50000,
};

/** Map sponsorship products: store product id -> area in miles (one week each). */
const SPONSOR_PRODUCTS: Record<string, number> = {
  'phixr.sponsor.area1': 1,
  'phixr.sponsor.area5': 5,
  'phixr.sponsor.area10': 10,
  'phixr.sponsor.area25': 25,
};

type Body = {
  platform: 'apple' | 'google';
  productId: string;
  /** Apple: the base64 app receipt. Google: the purchase token. */
  receipt: string;
  /** Map sponsorship: the pending order this purchase pays for. */
  sponsor?: { order_id: string };
  boost?: {
    post_id: string;
    age_bands?: string[];
    region_label?: string | null;
    tag_ids?: string[];
  };
};

/**
 * Apple. The app (expo-iap, StoreKit 2) sends each purchase as a signed JWS record; we
 * check Apple's signature on it ourselves (_shared/apple-jws.ts) - no Apple keys needed.
 * An old-style base64 app receipt still goes to verifyReceipt as before.
 */
async function verifyApple(receipt: string, productId: string) {
  if (/^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(receipt)) {
    const t = await verifyAppleTransaction(receipt, { bundleId: BUNDLE_ID, productId });
    if (!t) return { configured: true as const, ok: false as const, detail: 'signature or contents not valid' };
    return {
      configured: true as const,
      ok: true as const,
      transactionId: t.transactionId,
      quantity: t.quantity,
      test: t.environment !== 'Production',
      // Apple gives the price in thousandths of the currency unit (24990 = 24.99).
      pricePence: typeof t.price === 'number' ? Math.round(t.price / 10) : null,
      currency: t.currency ? t.currency.toLowerCase() : null,
      raw: { environment: t.environment, purchase_date_ms: t.purchaseDate, format: 'jws' },
    };
  }
  const secret = Deno.env.get('APPLE_SHARED_SECRET');
  if (!secret) return { configured: false as const };
  const payload = { 'receipt-data': receipt, password: secret, 'exclude-old-transactions': true };
  let res = await fetch('https://buy.itunes.apple.com/verifyReceipt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }).then((r) => r.json());
  if (res.status === 21007) {
    res = await fetch('https://sandbox.itunes.apple.com/verifyReceipt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((r) => r.json());
  }
  if (res.status !== 0) return { configured: true as const, ok: false as const, detail: `status ${res.status}` };
  const txns = (res.latest_receipt_info ?? res.receipt?.in_app ?? []) as Record<string, string>[];
  const txn = txns.find((t) => t.product_id === productId);
  if (!txn) return { configured: true as const, ok: false as const, detail: 'product not in receipt' };
  return {
    configured: true as const,
    ok: true as const,
    transactionId: String(txn.transaction_id),
    quantity: Number(txn.quantity ?? 1) || 1,
    test: res.environment === 'Sandbox',
    pricePence: null,
    currency: null,
    raw: { environment: res.environment, purchase_date_ms: txn.purchase_date_ms },
  };
}

/** Google Play purchases.products.get via a service account. */
async function verifyGoogle(purchaseToken: string, productId: string) {
  const saJson = Deno.env.get('GOOGLE_PLAY_SA_JSON');
  if (!saJson) return { configured: false as const };
  const sa = JSON.parse(saJson);
  // Mint an access token for androidpublisher via the JWT grant.
  const now = Math.floor(Date.now() / 1000);
  const header = btoa(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = btoa(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  );
  const unsigned = `${header}.${claims}`.replace(/=+/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const keyData = sa.private_key.replace(/-----[A-Z ]+-----|\n/g, '');
  const key = await crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(keyData), (c) => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const jwt = `${unsigned}.${btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/=+/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')}`;
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
  }).then((r) => r.json());
  if (!tokenRes.access_token) return { configured: true as const, ok: false as const, detail: 'auth failed' };

  const pkg = Deno.env.get('ANDROID_PACKAGE') ?? 'com.phixr.app';
  const res = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}/purchases/products/${productId}/tokens/${purchaseToken}`,
    { headers: { Authorization: `Bearer ${tokenRes.access_token}` } },
  ).then((r) => r.json());
  // purchaseState 0 = purchased.
  if (res.purchaseState !== 0) return { configured: true as const, ok: false as const, detail: `state ${res.purchaseState}` };
  return {
    configured: true as const,
    ok: true as const,
    transactionId: String(res.orderId ?? purchaseToken),
    quantity: Number(res.quantity ?? 1) || 1,
    // purchaseType 0 = a licence tester's test purchase (no money taken).
    test: res.purchaseType === 0,
    pricePence: null,
    currency: null,
    raw: { purchaseTimeMillis: res.purchaseTimeMillis, acknowledged: res.acknowledgementState, purchaseType: res.purchaseType },
  };
}

Deno.serve(
  withSentry('iap-validate', async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

    const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'unauthorized' }, 401);
    const svc = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: authErr } = await svc.auth.getUser(token);
    if (authErr || !userData.user) return json({ error: 'unauthorized' }, 401);
    const uid = userData.user.id;

    const body = (await req.json().catch(() => null)) as Body | null;
    if (!body || !body.receipt || !['apple', 'google'].includes(body.platform)) {
      return json({ error: 'bad_request' }, 400);
    }

    // --- Map sponsorship --------------------------------------------------------------
    const area = SPONSOR_PRODUCTS[body.productId];
    if (area) {
      if (!body.sponsor?.order_id) return json({ error: 'bad_request' }, 400);
      const { data: order } = await svc
        .from('sponsor_orders')
        .select('id, business_id, radius_miles, weeks, provider, status, sponsored_id')
        .eq('id', body.sponsor.order_id)
        .maybeSingle();
      if (!order || order.business_id !== uid || order.provider !== body.platform) {
        return json({ error: 'order_not_found' }, 404);
      }
      if (order.radius_miles !== area) return json({ error: 'wrong_product' }, 422);
      const v =
        body.platform === 'apple'
          ? await verifyApple(body.receipt, body.productId)
          : await verifyGoogle(body.receipt, body.productId);
      if (!v.configured) return json({ error: 'iap_not_configured' }, 503);
      if (!v.ok) return json({ error: 'receipt_invalid', detail: v.detail }, 402);
      if (v.test && !(await testPurchasesAllowed(svc))) return json({ error: 'test_purchase_refused' }, 402);
      const { data: sponsoredId, error } = await svc.rpc('fulfil_sponsor_order', {
        _order_id: order.id,
        _provider_ref: `${body.platform}:${v.transactionId}`,
        _paid_amount_pence: v.pricePence, // what the store charged, where it says (Apple)
        _weeks_paid: v.quantity,
      });
      if (error) {
        const used = /unique|already paid/.test(error.message);
        return json({ error: used ? 'already_redeemed' : 'sponsor_failed', detail: error.message }, used ? 409 : 422);
      }
      return json({ sponsored_id: sponsoredId });
    }

    // --- Boost --------------------------------------------------------------------------
    const impressions = PRODUCT_IMPRESSIONS[body.productId];
    if (!body.boost?.post_id || !impressions) return json({ error: 'bad_request' }, 400);

    const verdict =
      body.platform === 'apple'
        ? await verifyApple(body.receipt, body.productId)
        : await verifyGoogle(body.receipt, body.productId);
    if (!verdict.configured) return json({ error: 'iap_not_configured' }, 503);
    if (!verdict.ok) return json({ error: 'receipt_invalid', detail: verdict.detail }, 402);
    if (verdict.test && !(await testPurchasesAllowed(svc))) return json({ error: 'test_purchase_refused' }, 402);

    const { data: boostId, error } = await svc.rpc('create_boost_from_iap', {
      _user_id: uid,
      _post_id: body.boost.post_id,
      _impressions: impressions,
      _age_bands: body.boost.age_bands ?? [],
      _region_label: body.boost.region_label ?? null,
      _tag_ids: body.boost.tag_ids ?? [],
      _provider: body.platform,
      _transaction_id: `${body.platform}:${verdict.transactionId}`,
      _product_id: body.productId,
      _amount_pence: verdict.pricePence, // what the store charged, where it says (Apple)
      _currency: verdict.currency,
      _raw: verdict.raw,
    });
    if (error) {
      const already = error.message.includes('already redeemed');
      return json({ error: already ? 'already_redeemed' : 'boost_failed', detail: error.message }, already ? 409 : 422);
    }
    return json({ boost_id: boostId });
  }),
);
