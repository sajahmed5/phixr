import { assertEquals } from 'jsr:@std/assert@1';

import { secretMatches } from './secret.ts';

Deno.test('matches when both sides carry the same configured secret', () => {
  assertEquals(secretMatches('s3cr3t-value', 's3cr3t-value'), true);
});

Deno.test('refuses a wrong secret', () => {
  assertEquals(secretMatches('s3cr3t-value', 's3cr3t-valuX'), false);
  assertEquals(secretMatches('s3cr3t-value', 'completely-different'), false);
});

Deno.test('FAILS CLOSED when no secret is configured', () => {
  assertEquals(secretMatches('', ''), false);
  assertEquals(secretMatches('', 'anything'), false);
  assertEquals(secretMatches(null, 'anything'), false);
  assertEquals(secretMatches(undefined, 'anything'), false);
});

Deno.test('refuses when the caller presented nothing', () => {
  assertEquals(secretMatches('s3cr3t-value', ''), false);
  assertEquals(secretMatches('s3cr3t-value', null), false);
  assertEquals(secretMatches('s3cr3t-value', undefined), false);
});

Deno.test('compares by bytes, not by JavaScript string quirks', () => {
  assertEquals(secretMatches('pässword', 'pässword'), true);
  assertEquals(secretMatches('pässword', 'password'), false);
  // Same character, different encodings (é precomposed vs e + combining accent)
  assertEquals(secretMatches('café', 'café'), false);
});

Deno.test('length differences refuse', () => {
  assertEquals(secretMatches('abc', 'abcd'), false);
  assertEquals(secretMatches('abcd', 'abc'), false);
});
