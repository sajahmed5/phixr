// sponsor-checkout — starts a Stripe payment for a map sponsorship (Promote on the map).
//
// Called by the joinphixr.com/promote page with the signed-in business's token. It
// creates a PENDING order as that user (create_sponsor_order checks they're a business,
// the place is theirs and verified, and works out the price from settings), then opens a
// Stripe Checkout for exactly that price. Nothing goes live here: stripe-webhook does that
// when Stripe confirms the payment.
//
// FAILS CLOSED: without STRIPE_SECRET_KEY (or with the stripe_enabled setting off) it
// answers 503 stripe_not_configured and nothing is created at Stripe.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { withSentry } from '../_shared/sentry.ts';
import { formEncode } from '../_shared/stripe.ts';

const SITE = Deno.env.get('PROMOTE_SITE_URL') ?? 'https://joinphixr.com/promote';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}

type Body = { venue_id?: string; radius_miles?: number; weeks?: number; keywords?: string[] };

Deno.serve(
  withSentry('sponsor-checkout', async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

    const auth = req.headers.get('Authorization') ?? '';
    if (!/^Bearer\s+\S+/i.test(auth)) return json({ error: 'unauthorized' }, 401);

    const url = Deno.env.get('SUPABASE_URL')!;
    const svc = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
    const { data: enabledRow } = await svc
      .from('platform_settings')
      .select('value')
      .eq('key', 'stripe_enabled')
      .maybeSingle();
    if (!stripeKey || Number(enabledRow?.value ?? 0) < 1) return json({ error: 'stripe_not_configured' }, 503);

    const body = (await req.json().catch(() => null)) as Body | null;
    if (!body?.venue_id || !body.radius_miles || !body.weeks) return json({ error: 'bad_request' }, 400);

    // The order is made AS the business, so every check in create_sponsor_order applies to them.
    const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: auth } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: order, error: orderErr } = await asUser.rpc('create_sponsor_order', {
      _venue_id: body.venue_id,
      _radius: body.radius_miles,
      _weeks: body.weeks,
      _keywords: body.keywords ?? [],
      _provider: 'stripe',
    });
    if (orderErr || !order) return json({ error: 'order_refused', detail: orderErr?.message }, 422);

    const o = order as { order_id: string; amount_pence: number; weeks: number; radius_miles: number };
    const { data: venue } = await svc.from('venues').select('name').eq('id', body.venue_id).maybeSingle();
    const name = `Phixr map sponsorship: ${venue?.name ?? 'your place'}, within ${o.radius_miles} mile${
      o.radius_miles === 1 ? '' : 's'
    }`;

    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        // One order, one session, even if this request is retried.
        'Idempotency-Key': `sponsor-${o.order_id}`,
      },
      body: formEncode({
        mode: 'payment',
        'line_items[0][quantity]': o.weeks,
        'line_items[0][price_data][currency]': 'gbp',
        'line_items[0][price_data][unit_amount]': Math.round(o.amount_pence / o.weeks),
        'line_items[0][price_data][product_data][name]': name,
        'line_items[0][price_data][product_data][description]': 'Per week. Shown as Sponsored on the Phixr map.',
        client_reference_id: o.order_id,
        'metadata[order_id]': o.order_id,
        'payment_intent_data[metadata][order_id]': o.order_id,
        success_url: `${SITE}?paid={CHECKOUT_SESSION_ID}`,
        cancel_url: `${SITE}?cancelled=1`,
      }),
    });
    const session = (await res.json().catch(() => ({}))) as { id?: string; url?: string; error?: { message?: string } };
    if (!res.ok || !session.id || !session.url) {
      await svc.rpc('cancel_sponsor_order', { _order_id: o.order_id });
      return json({ error: 'stripe_failed', detail: session.error?.message }, 502);
    }
    await svc.rpc('attach_sponsor_checkout', { _order_id: o.order_id, _session_id: session.id });
    return json({ url: session.url, order_id: o.order_id });
  }),
);
