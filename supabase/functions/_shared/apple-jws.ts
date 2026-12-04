// Checking an App Store purchase on the server (StoreKit 2).
//
// On iPhone the app gets each purchase as a JWS: a signed record of the transaction
// (product, quantity, transaction id, app, environment). Apple signs it with a
// certificate chain that ends at Apple Root CA - G3, carried in the JWS header (x5c).
// We check, all of it, before believing a word of the payload:
//   1. the chain's root is exactly Apple Root CA - G3 (pinned by its SHA-256 fingerprint);
//   2. each certificate is signed by the next one up, and is in date;
//   3. the intermediate and leaf carry Apple's App Store receipt-signing markers (OIDs);
//   4. the JWS itself is signed (ES256) by the leaf certificate;
//   5. it's for our app (bundle id) and the product we expect.
// FAILS CLOSED: anything missing, malformed or unexpected means "not a real purchase".
// This replaces Apple's old verifyReceipt call, which expects the old receipt format and
// rejects these records.
import * as x509 from 'npm:@peculiar/x509@1.12.3';

/** SHA-256 of Apple Root CA - G3 (https://www.apple.com/certificateauthority/), as hex. */
export const APPLE_ROOT_G3_SHA256 = '63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179';
/** Apple's markers: WWDR intermediate, and the App Store receipt-signing leaf. */
const OID_INTERMEDIATE = '1.2.840.113635.100.6.2.1';
const OID_LEAF = '1.2.840.113635.100.6.11.1';

export type AppleTransaction = {
  transactionId: string;
  originalTransactionId?: string;
  bundleId: string;
  productId: string;
  quantity: number;
  type?: string;
  environment?: string;
  purchaseDate?: number;
  revocationDate?: number;
  price?: number;
  currency?: string;
};

export type VerifyOptions = {
  bundleId: string;
  productId: string;
  /** Pinned root fingerprint; tests pass their own. */
  rootSha256?: string;
  /** Require Apple's OID markers (tests with home-made certificates turn this off). */
  requireAppleOids?: boolean;
  now?: Date;
};

function binToBytes(bin: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return binToBytes(atob(b64));
}

function b64ToBytes(s: string): Uint8Array<ArrayBuffer> {
  return binToBytes(atob(s));
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hasOid(cert: x509.X509Certificate, oid: string): boolean {
  return cert.extensions.some((e) => e.type === oid);
}

function inDate(cert: x509.X509Certificate, now: Date): boolean {
  return cert.notBefore.getTime() <= now.getTime() && now.getTime() <= cert.notAfter.getTime();
}

/** The verified transaction, or null if this isn't a genuine purchase of `productId` for us. */
export async function verifyAppleTransaction(jws: string, opts: VerifyOptions): Promise<AppleTransaction | null> {
  try {
    const parts = jws.split('.');
    if (parts.length !== 3) return null;
    const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0]))) as { alg?: string; x5c?: string[] };
    if (header.alg !== 'ES256' || !Array.isArray(header.x5c) || header.x5c.length !== 3) return null;

    const [leafDer, interDer, rootDer] = header.x5c.map(b64ToBytes);
    // 1. The root is Apple's (not merely something calling itself Apple).
    if ((await sha256Hex(rootDer)) !== (opts.rootSha256 ?? APPLE_ROOT_G3_SHA256)) return null;

    const leaf = new x509.X509Certificate(leafDer);
    const inter = new x509.X509Certificate(interDer);
    const root = new x509.X509Certificate(rootDer);
    const now = opts.now ?? new Date();

    // 2. Each link signed by the one above, and in date.
    if (!inDate(leaf, now) || !inDate(inter, now) || !inDate(root, now)) return null;
    if (!(await inter.verify({ publicKey: root.publicKey, signatureOnly: true }))) return null;
    if (!(await leaf.verify({ publicKey: inter.publicKey, signatureOnly: true }))) return null;

    // 3. Apple's App Store markers.
    if (opts.requireAppleOids !== false) {
      if (!hasOid(inter, OID_INTERMEDIATE) || !hasOid(leaf, OID_LEAF)) return null;
    }

    // 4. The record itself, signed by the leaf (ES256: raw r||s over "header.payload").
    const key = await crypto.subtle.importKey(
      'spki',
      leaf.publicKey.rawData,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      b64urlToBytes(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!ok) return null;

    // 5. For us, and for this product, and not refunded.
    const t = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1]))) as AppleTransaction;
    if (t.bundleId !== opts.bundleId || t.productId !== opts.productId) return null;
    if (!t.transactionId || t.revocationDate) return null;
    return { ...t, transactionId: String(t.transactionId), quantity: Number(t.quantity ?? 1) || 1 };
  } catch {
    return null;
  }
}
