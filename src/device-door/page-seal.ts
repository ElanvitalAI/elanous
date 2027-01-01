// The device's end of the seal for a page on a TV or in glasses: the same bytes as relay/channel.ts, without WebAssembly and without a megabyte of it.
// scripts/device-door/page-line.ts puts it in the place of relay/channel.ts and node:crypto. Held to wire-example.json and to the real channel by a test.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { sha256 } from '@noble/hashes/sha2.js';

type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, n) => v === b[n]);
const join = (...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const counter = (n: number): Uint8Array => { const b = new Uint8Array(8), v = new DataView(b.buffer); v.setUint32(0, Math.floor(n / 2 ** 32)); v.setUint32(4, n >>> 0); return b; };
const nonce = (n: number): Uint8Array => join(new Uint8Array(16), counter(n));

class PageChannel {
  private up = 0; private down = 0;
  constructor(private readonly tx: Uint8Array, private readonly rx: Uint8Array) {}
  seal(plain: Uint8Array): Result<Uint8Array<ArrayBuffer>> { const head = counter(this.up); const frame = join(head, xchacha20poly1305(this.tx, nonce(this.up), head).encrypt(plain)); this.up += 1; return { ok: true, value: frame }; }
  open(frame: Uint8Array): Result<Uint8Array> {
    const head = frame.slice(0, 8);
    if (frame.length < 24 || !same(head, counter(this.down))) return { ok: false, reason: 'not the next frame' };
    try { const value = xchacha20poly1305(this.rx, nonce(this.down), head).decrypt(frame.slice(8)); this.down += 1; return { ok: true, value }; } catch { return { ok: false, reason: 'frame authentication failed' }; }
  }
}
export type EncryptedChannel = PageChannel;

/** libsodium's crypto_kx, client side, from a seed. */
export async function createPhoneChannel(server: Uint8Array, expected: Uint8Array, seed: Uint8Array): Promise<Result<{ phonePublicKey: Uint8Array<ArrayBuffer>; channel: PageChannel }>> {
  if (server.length !== 32 || !same(server, expected)) return { ok: false, reason: 'wrong daemon public key' };
  try {
    const secret = blake2b(seed, { dkLen: 32 }), mine = x25519.getPublicKey(secret), keys = blake2b(join(x25519.getSharedSecret(secret, server), mine, server), { dkLen: 64 });
    return { ok: true, value: { phonePublicKey: join(mine), channel: new PageChannel(keys.slice(32), keys.slice(0, 32)) } };
  } catch { return { ok: false, reason: 'invalid daemon public key' }; } // a key that gives an all-zero secret
}

/** As much of node:crypto as wire.ts uses. */
export function createHash(_kind: 'sha256') {
  const sum = sha256.create();
  const hash = {
    update(part: Uint8Array | string) { sum.update(typeof part === 'string' ? new TextEncoder().encode(part) : part); return hash; },
    digest(as: 'hex' | 'base64' | 'base64url'): string {
      const bytes = sum.digest();
      if (as === 'hex') return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      const text = btoa(String.fromCharCode(...bytes));
      return as === 'base64' ? text : text.replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
    },
  };
  return hash;
}
