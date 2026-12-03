// stripe-webhook — Stripe tells us a payment happened; we put the sponsored spot live.
//
// Deploy with --no-verify-jwt: Stripe has no Supabase token. Instead every request must
// carry a valid Stripe-Signature for STRIPE_WEBHOOK_SECRET (checked in
// _shared/stripe.ts). FAILS CLOSED: no secret configured, or a bad/stale signature, and
// nothing happens.
//
// Events handled:
//   checkout.session.completed (paid)          -> fulfil_sponsor_order
//   checkout.session.async_payment_succeeded   -> fulfil_sponsor_order
//   checkout.session.expired                   -> cancel_sponsor_order
// fulfil_sponsor_order checks the session id and the amount against the order and is safe
// to call twice, so Stripe's retries never double up a spot.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

import { withSentry } from '../_shared/sentry.ts';
import { verifyStripeSignature } from '../_shared/stripe.ts';

type Session = {
  id: string;
  payment_status?: string;
  amount_total?: number | null;
  metadata?: Record<string, string> | null;
  line_items?: unknown;
};

Deno.serve(
  withSentry('stripe-webhook', async (req) => {
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });

    const raw = await req.text();
    const ok = await verifyStripeSignature(
      raw,
      req.headers.get('Stripe-Signature'),
      Deno.env.get('STRIPE_WEBHOOK_SECRET'),
    );
    if (!ok) return new Response('bad signature', { status: 400 });

    const event = JSON.parse(raw) as { type: string; data: { object: Session } };
    const s = event.data?.object;
    const orderId = s?.metadata?.order_id;
    if (!orderId) return new Response('ignored', { status: 200 }); // not one of ours

    const svc = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    if (event.type === 'checkout.session.expired') {
      await svc.rpc('cancel_sponsor_order', { _order_id: orderId });
      return new Response('cancelled', { status: 200 });
    }

    const paid =
      (event.type === 'checkout.session.completed' && s.payment_status === 'paid') ||
      event.type === 'checkout.session.async_payment_succeeded';
    if (!paid) return new Response('not paid yet', { status: 200 });

    const { data: order } = await svc.from('sponsor_orders').select('weeks').eq('id', orderId).maybeSingle();
    if (!order) return new Response('no such order', { status: 200 });

    const { error } = await svc.rpc('fulfil_sponsor_order', {
      _order_id: orderId,
      _provider_ref: s.id,
      _paid_amount_pence: s.amount_total ?? null,
      _weeks_paid: order.weeks,
    });
    // A refusal (wrong amount, wrong session) is logged and NOT retried by Stripe;
    // anything else (database down) gets a 500 so Stripe tries again.
    if (error) {
      const refused = /sponsor:/.test(error.message);
      console.error('fulfil_sponsor_order', orderId, error.message);
      return new Response(refused ? 'refused' : 'retry', { status: refused ? 200 : 500 });
    }
    return new Response('ok', { status: 200 });
  }),
);
