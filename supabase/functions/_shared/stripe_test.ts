import { assert, assertEquals } from 'jsr:@std/assert@1';

import { formEncode, hmacSha256Hex, verifyStripeSignature } from './stripe.ts';

const SECRET = 'whsec_test_secret';
const BODY = '{"id":"evt_1","type":"checkout.session.completed"}';
const NOW = 1_800_000_000;

async function header(t: number, secret = SECRET, body = BODY) {
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${body}`)}`;
}

Deno.test('a genuine, fresh Stripe webhook is accepted', async () => {
  assert(await verifyStripeSignature(BODY, await header(NOW), SECRET, NOW));
});

Deno.test('fails closed with no secret configured', async () => {
  assert(!(await verifyStripeSignature(BODY, await header(NOW), '', NOW)));
  assert(!(await verifyStripeSignature(BODY, await header(NOW), undefined, NOW)));
});

Deno.test('refuses a missing or malformed header', async () => {
  assert(!(await verifyStripeSignature(BODY, null, SECRET, NOW)));
  assert(!(await verifyStripeSignature(BODY, 'nonsense', SECRET, NOW)));
  assert(!(await verifyStripeSignature(BODY, `t=${NOW}`, SECRET, NOW)));
});

Deno.test('refuses a body that was changed', async () => {
  assert(!(await verifyStripeSignature(BODY.replace('evt_1', 'evt_2'), await header(NOW), SECRET, NOW)));
});

Deno.test('refuses a signature made with another secret', async () => {
  assert(!(await verifyStripeSignature(BODY, await header(NOW, 'whsec_other'), SECRET, NOW)));
});

Deno.test('refuses an old (replayed) webhook', async () => {
  assert(!(await verifyStripeSignature(BODY, await header(NOW - 301), SECRET, NOW)));
  assert(await verifyStripeSignature(BODY, await header(NOW - 299), SECRET, NOW));
});

Deno.test('accepts when one of several v1 signatures matches (secret rotation)', async () => {
  const good = await header(NOW);
  const h = `t=${NOW},v1=deadbeef,${good.split(',')[1]}`;
  assert(await verifyStripeSignature(BODY, h, SECRET, NOW));
});

Deno.test('form encoding uses Stripe bracket keys', () => {
  assertEquals(formEncode({ 'line_items[0][quantity]': 2, mode: 'payment' }),
    'line_items%5B0%5D%5Bquantity%5D=2&mode=payment');
});
