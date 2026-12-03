import { assertEquals } from 'jsr:@std/assert@1';

import { clientIp, normaliseHandle, safeRedirect } from './login-id.ts';

Deno.test('a handle is tidied: @, spaces and capitals', () => {
  assertEquals(normaliseHandle('@Saj '), 'saj');
  assertEquals(normaliseHandle('phixr_teentest'), 'phixr_teentest');
});

Deno.test('anything that cannot be a handle is refused', () => {
  assertEquals(normaliseHandle('ab'), null); // too short
  assertEquals(normaliseHandle('a'.repeat(31)), null); // too long
  assertEquals(normaliseHandle('saj@example.com'), null); // an email
  assertEquals(normaliseHandle("saj'; drop table x"), null);
  assertEquals(normaliseHandle(42), null);
  assertEquals(normaliseHandle(undefined), null);
});

Deno.test('the caller address is the first forwarded one', () => {
  assertEquals(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' })), '1.2.3.4');
  assertEquals(clientIp(new Headers({ 'x-real-ip': '5.6.7.8' })), '5.6.7.8');
  assertEquals(clientIp(new Headers()), 'unknown');
});

Deno.test('only the app reset page may be a reset link', () => {
  assertEquals(safeRedirect('phixr:///reset-password'), 'phixr:///reset-password');
  assertEquals(safeRedirect('exp://192.168.1.5:8081/--/reset-password'), 'exp://192.168.1.5:8081/--/reset-password');
  assertEquals(safeRedirect('https://evil.example/reset-password'), undefined);
  assertEquals(safeRedirect('phixr:///somewhere-else'), undefined);
  assertEquals(safeRedirect(7), undefined);
});
