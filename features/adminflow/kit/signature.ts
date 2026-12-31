// PURPOSE: Check that a request really comes from AdminFlow. Exact copy from the AdminFlow repo (connector-kit/src/signature.ts): change it there.
const TIME = 'x-adminflow-time';
const ONCE = 'x-adminflow-once';
const SIGNATURE = 'x-adminflow-signature';
/** How far the two clocks may differ. A request can still be used only once, so the longer time gives nobody a second try. */
const MAX_AGE = 5 * 60_000;

export type SignedPath = '/health' | '/access' | '/session' | '/people';

const toBase64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
/** The body names the application, so a request signed for one application is worthless to another. */
const message = (time: string, once: string, path: SignedPath, body: string) => new TextEncoder().encode([time, once, path, body].join('\n'));

/** The private half stays in AdminFlow. Applications only ever hold the public half. */
export async function createKeyPair() {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair;
  return {
    privateKey: toBase64(await crypto.subtle.exportKey('pkcs8', pair.privateKey)),
    publicKey: toBase64(await crypto.subtle.exportKey('raw', pair.publicKey)),
  };
}
export const readPrivateKey = (text: string) => crypto.subtle.importKey('pkcs8', fromBase64(text), 'Ed25519', false, ['sign']);
const readPublicKey = (text: string) => crypto.subtle.importKey('raw', fromBase64(text), 'Ed25519', false, ['verify']);

export async function signRequest(key: CryptoKey, path: SignedPath, body: string, now = Date.now()): Promise<Record<string, string>> {
  const time = String(now);
  const once = crypto.randomUUID();
  return { [TIME]: time, [ONCE]: once, [SIGNATURE]: toBase64(await crypto.subtle.sign('Ed25519', key, message(time, once, path, body))) };
}

/** The request's one-time value when the signature is right and recent, otherwise null. */
export async function checkSignature(publicKey: string, headers: Headers, path: SignedPath, body: string, now = Date.now()): Promise<string | null> {
  const [time, once, signature] = [TIME, ONCE, SIGNATURE].map((name) => headers.get(name) ?? '') as [string, string, string];
  if (!once || !(Math.abs(now - Number(time)) <= MAX_AGE)) return null;
  try {
    return (await crypto.subtle.verify('Ed25519', await readPublicKey(publicKey), fromBase64(signature), message(time, once, path, body))) ? once : null;
  } catch {
    return null;
  }
}
