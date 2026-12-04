// The iPhone purchase check. Builds a home-made root -> intermediate -> leaf chain (the
// same shape Apple uses), signs purchase records with it, and checks that only a genuine,
// untampered record for our app and product is accepted.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import * as x509 from 'npm:@peculiar/x509@1.12.3';

import { APPLE_ROOT_G3_SHA256, verifyAppleTransaction } from './apple-jws.ts';

x509.cryptoProvider.set(crypto);

const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const NOW = new Date('2026-12-04T12:00:00Z');
const BUNDLE = 'com.phixr.app';

type Chain = { root: x509.X509Certificate; inter: x509.X509Certificate; leaf: x509.X509Certificate; leafKeys: CryptoKeyPair };

async function makeChain(appleMarkers = false): Promise<Chain> {
  const rootKeys = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const interKeys = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const leafKeys = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const from = new Date('2026-01-01'), to = new Date('2027-01-01');
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01', name: 'CN=Test Root', notBefore: from, notAfter: to, keys: rootKeys, signingAlgorithm: ALG,
  });
  const inter = await x509.X509CertificateGenerator.create({
    serialNumber: '02', subject: 'CN=Test Intermediate', issuer: root.subject, notBefore: from, notAfter: to,
    publicKey: interKeys.publicKey, signingKey: rootKeys.privateKey, signingAlgorithm: ALG,
    extensions: appleMarkers ? [new x509.Extension('1.2.840.113635.100.6.2.1', false, new Uint8Array([5, 0]))] : [],
  });
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: '03', subject: 'CN=Test Leaf', issuer: inter.subject, notBefore: from, notAfter: to,
    publicKey: leafKeys.publicKey, signingKey: interKeys.privateKey, signingAlgorithm: ALG,
    extensions: appleMarkers ? [new x509.Extension('1.2.840.113635.100.6.11.1', false, new Uint8Array([5, 0]))] : [],
  });
  return { root, inter, leaf, leafKeys };
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));

async function sign(chain: Chain, payload: Record<string, unknown>, signer?: CryptoKey): Promise<string> {
  const header = { alg: 'ES256', x5c: [b64(chain.leaf.rawData), b64(chain.inter.rawData), b64(chain.root.rawData)] };
  const h = b64url(new TextEncoder().encode(JSON.stringify(header)));
  const p = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer ?? chain.leafKeys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
}

async function fingerprint(c: x509.X509Certificate) {
  const d = await crypto.subtle.digest('SHA-256', c.rawData);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const purchase = { transactionId: '2000000123', bundleId: BUNDLE, productId: 'phixr.sponsor.area5', quantity: 2, type: 'Consumable', environment: 'Sandbox' };

Deno.test('a genuine purchase record is accepted, with its quantity', async () => {
  const chain = await makeChain();
  const t = await verifyAppleTransaction(await sign(chain, purchase), {
    bundleId: BUNDLE, productId: 'phixr.sponsor.area5', rootSha256: await fingerprint(chain.root), requireAppleOids: false, now: NOW,
  });
  assertEquals(t?.transactionId, '2000000123');
  assertEquals(t?.quantity, 2);
});

Deno.test('the real check only trusts Apple Root CA - G3', async () => {
  const chain = await makeChain();
  // Same record, but the pinned root is Apple's: a home-made chain is refused.
  assertEquals(await verifyAppleTransaction(await sign(chain, purchase), { bundleId: BUNDLE, productId: 'phixr.sponsor.area5', now: NOW }), null);
  assertEquals(APPLE_ROOT_G3_SHA256.length, 64);
});

Deno.test('refuses a record whose contents were changed after signing', async () => {
  const chain = await makeChain();
  const [h, , s] = (await sign(chain, purchase)).split('.');
  const forged = b64url(new TextEncoder().encode(JSON.stringify({ ...purchase, quantity: 50 })));
  assertEquals(await verifyAppleTransaction(`${h}.${forged}.${s}`, {
    bundleId: BUNDLE, productId: 'phixr.sponsor.area5', rootSha256: await fingerprint(chain.root), requireAppleOids: false, now: NOW,
  }), null);
});

Deno.test('refuses a record signed by a key that is not the leaf certificate', async () => {
  const chain = await makeChain();
  const other = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  assertEquals(await verifyAppleTransaction(await sign(chain, purchase, other.privateKey), {
    bundleId: BUNDLE, productId: 'phixr.sponsor.area5', rootSha256: await fingerprint(chain.root), requireAppleOids: false, now: NOW,
  }), null);
});

Deno.test('refuses another app or another product', async () => {
  const chain = await makeChain();
  const fp = await fingerprint(chain.root);
  const opts = { rootSha256: fp, requireAppleOids: false, now: NOW };
  assertEquals(await verifyAppleTransaction(await sign(chain, { ...purchase, bundleId: 'com.other.app' }), { ...opts, bundleId: BUNDLE, productId: 'phixr.sponsor.area5' }), null);
  assertEquals(await verifyAppleTransaction(await sign(chain, purchase), { ...opts, bundleId: BUNDLE, productId: 'phixr.sponsor.area25' }), null);
});

Deno.test('refuses a refunded purchase', async () => {
  const chain = await makeChain();
  assertEquals(await verifyAppleTransaction(await sign(chain, { ...purchase, revocationDate: 1_800_000_000_000 }), {
    bundleId: BUNDLE, productId: 'phixr.sponsor.area5', rootSha256: await fingerprint(chain.root), requireAppleOids: false, now: NOW,
  }), null);
});

Deno.test('refuses certificates out of date, and Apple markers are required by default', async () => {
  const chain = await makeChain();
  const fp = await fingerprint(chain.root);
  const jws = await sign(chain, purchase);
  assertEquals(await verifyAppleTransaction(jws, { bundleId: BUNDLE, productId: 'phixr.sponsor.area5', rootSha256: fp, requireAppleOids: false, now: new Date('2028-01-01') }), null);
  // Home-made certificates lack Apple's OIDs, so with the default (required) they fail.
  assertEquals(await verifyAppleTransaction(jws, { bundleId: BUNDLE, productId: 'phixr.sponsor.area5', rootSha256: fp, now: NOW }), null);
});

Deno.test('control: a chain carrying Apple\'s markers passes when markers are required', async () => {
  const chain = await makeChain(true);
  const t = await verifyAppleTransaction(await sign(chain, purchase), {
    bundleId: BUNDLE, productId: 'phixr.sponsor.area5', rootSha256: await fingerprint(chain.root), now: NOW,
  });
  assertEquals(t?.transactionId, '2000000123');
});

Deno.test('refuses junk', async () => {
  for (const junk of ['', 'abc', 'a.b.c', 'eyJhbGciOiJub25lIn0.e30.']) {
    assertEquals(await verifyAppleTransaction(junk, { bundleId: BUNDLE, productId: 'x', now: NOW }), null);
  }
  assert(true);
});
