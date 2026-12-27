// What a visitor writes on a member's page is locked in the visitor's browser and opened only on the member's own computer (MEMBER-WEB-PUBLISH).
// The browser half is written out as text in proprietary/members/pg/site-script.ts; both halves are tested against each other.
import { subtle } from 'node:crypto';

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;
const encode = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as Uint8Array).toString('base64url');

/** The private half stays with the member (personal vault); only the public half goes to our server. */
export async function newSiteKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = await subtle.generateKey(CURVE, true, ['deriveBits']) as CryptoKeyPair;
  return { publicKey: encode(await subtle.exportKey('raw', pair.publicKey)), privateKey: encode(await subtle.exportKey('pkcs8', pair.privateKey)) };
}

export interface SealedMessage { readonly id: string; readonly part: string; readonly slots: readonly string[]; readonly sealed: string }
/** The content as the visitor sent it. Throws when anything was changed on the way, the number, the part and the slots included. */
export async function openSiteMessage(privateKey: string, message: SealedMessage): Promise<unknown> {
  const bytes = Buffer.from(message.sealed, 'base64url'); // 65 bytes of one-time public key, 12 of nonce, then the locked text
  const mine = await subtle.importKey('pkcs8', Buffer.from(privateKey, 'base64url'), CURVE, false, ['deriveBits']);
  const theirs = await subtle.importKey('raw', bytes.subarray(0, 65), CURVE, false, []);
  const shared = await subtle.importKey('raw', await subtle.deriveBits({ name: 'ECDH', public: theirs }, mine, 256), 'HKDF', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: bytes.subarray(0, 65), info: new TextEncoder().encode('elanous-site@1') }, shared, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const text = await subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(65, 77), additionalData: new TextEncoder().encode(`${message.id}\n${message.part}\n${[...message.slots].sort().join(',')}`) }, key, bytes.subarray(77));
  return JSON.parse(new TextDecoder().decode(text));
}
