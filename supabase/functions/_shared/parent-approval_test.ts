import { assert, assertEquals, assertNotEquals } from 'jsr:@std/assert@1';

import { hashToken, looksLikeEmail, looksLikeToken, newToken, parentEmail, readDecision } from './parent-approval.ts';

Deno.test('a new token is 43 URL-safe characters and different each time', () => {
  const a = newToken();
  const b = newToken();
  assert(looksLikeToken(a));
  assert(looksLikeToken(b));
  assertNotEquals(a, b);
});

Deno.test('the hash is stable SHA-256 hex and not the token itself', async () => {
  const t = newToken();
  const h = await hashToken(t);
  assertEquals(h, await hashToken(t));
  assertEquals(h.length, 64);
  assert(!h.includes(t));
});

Deno.test('odd tokens are refused before reaching the database', () => {
  assert(!looksLikeToken(''));
  assert(!looksLikeToken('short'));
  assert(!looksLikeToken("x'; drop table".padEnd(43, 'a')));
  assert(!looksLikeToken(42));
});

Deno.test('email shape check', () => {
  assert(looksLikeEmail('mum@example.com'));
  assert(!looksLikeEmail('mum@example'));
  assert(!looksLikeEmail('not an email'));
});

Deno.test("the email escapes the teen's name in HTML", () => {
  const m = parentEmail({ childName: '<b>Maya</b>', childHandle: 'maya', link: 'https://joinphixr.com/parent?t=x' });
  assert(m.html.includes('&lt;b&gt;Maya&lt;/b&gt;'));
  assert(!m.html.includes('<b>Maya</b>'));
  assert(m.text.includes('https://joinphixr.com/parent?t=x'));
});

Deno.test('a decision is read carefully', () => {
  assertEquals(readDecision({}), null);
  const d = readDecision({ approve: true, name: '  Mum ', relation: 'mother', email: ' Mum@Example.com ', dob: '1985-01-31', confirmed: true });
  assertEquals(d, { approve: true, name: 'Mum', relation: 'mother', email: 'mum@example.com', dob: '1985-01-31', confirmed: true });
  const bad = readDecision({ approve: true, relation: 'uncle', dob: '31/01/1985', confirmed: 'yes' });
  assertEquals(bad?.relation, null);
  assertEquals(bad?.dob, null);
  assertEquals(bad?.confirmed, false);
});

Deno.test('a joining request is worded as joining, not going public', () => {
  const join = parentEmail({ childName: 'Maya', childHandle: 'maya', link: 'https://joinphixr.com/parent?t=x', purpose: 'join' });
  assert(join.subject.includes('join Phixr'));
  assert(join.text.includes('have a Phixr account'));
  const pub = parentEmail({ childName: 'Maya', childHandle: 'maya', link: 'https://joinphixr.com/parent?t=x' });
  assert(pub.subject.includes('public'));
});
