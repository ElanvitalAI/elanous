// DEVICE-CLIENT — the wire a small device speaks to its person's Elanous, version 1 (내부 문서 `DEVICE-CLIENT`).
// Both ends use this file; the Swift end is written from the document and checked against wire-example.json.
import { createHash } from 'node:crypto';

export const WIRE_VERSION = 1;
export const DEVICE_KINDS = ['lg', 'samsung', 'appletv', 'glasses', 'ipad', 'phone', 'watch'] as const;
export type DeviceKind = typeof DEVICE_KINDS[number];
/** A screen that others can read too: it starts with SEE only, and without titles. */
/** Worn or carried by one person: nobody else reads its glass. */
export const OWN_KINDS: readonly DeviceKind[] = ['glasses', 'phone', 'watch'];
export const SHARED_KINDS: readonly DeviceKind[] = ['lg', 'samsung', 'appletv'];
export const RIGHTS = ['see', 'say', 'decide'] as const;
export type Right = typeof RIGHTS[number];

export type WorkState = 'wait' | 'run' | 'ask' | 'done' | 'failed' | 'stopped';
export interface WorkItem {
  readonly i: string; readonly name: string; readonly s: WorkState;
  readonly front?: true; readonly parent?: string; readonly say?: string; readonly who?: string; /** When it was asked for, ms. */ readonly start?: number; /** When it ended, ms: only if this Elanous saw it end. */ readonly at?: number;
  /** The other worker whose result this one looks at. */ readonly check?: string;
  readonly result?: { readonly kind: 'line' | 'poster' | 'posters' | 'list' | 'choice'; readonly text?: string; readonly items?: readonly string[]; /** Of a poster: the picture as plain shapes. It may come before the work is done, first empty, and grow. */ readonly svg?: string; /** Of a list that many write together: how many have written. It comes before the work is done and grows; `text` closes it. */ readonly voices?: number };
  readonly ask?: string; readonly why?: string; readonly cost?: string; readonly stamp?: string; readonly can?: readonly ('yes' | 'no')[]; readonly locked?: true;
}

// Pages use this file too, so nothing here is Node's alone.
const b64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
export const toBase64 = b64;
/** Exactly `length` bytes, or null. */
export function fromBase64(text: unknown, length: number): Uint8Array<ArrayBuffer> | null {
  if (typeof text !== 'string' || text.length > 4 * Math.ceil(length / 3)) return null;
  try { const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0)); return bytes.length === length && b64(bytes) === text ? bytes : null; } catch { return null; }
}

/** The device binds itself to its own random part before it sees the other side's: whoever sits in between cannot aim for equal digits. */
export const commitment = (deviceNonce: Uint8Array, devicePublicKey: Uint8Array): string =>
  createHash('sha256').update(deviceNonce).update(devicePublicKey).digest('base64');

/** The six digits both ends work out for themselves. They are never sent. */
export function digits(deviceNonce: Uint8Array, serverNonce: Uint8Array, devicePublicKey: Uint8Array, serverPublicKey: Uint8Array): string {
  const sum = createHash('sha256').update('elanous-device-code-1').update(deviceNonce).update(serverNonce).update(devicePublicKey).update(serverPublicKey).digest('hex');
  return String(Number.parseInt(sum.slice(0, 8), 16) % 1_000_000).padStart(6, '0');
}

/** With this a device that already has its key comes back through the relay. Elanous works it out from the hash it kept, the relay learns only its hash. */
export const comeBackTicket = (keyHash: string): string => `edt_${createHash('sha256').update('elanous-device-come-back-1').update(keyHash).digest('base64url')}`;
export const keyHash = (key: string): string => createHash('sha256').update(key).digest('hex');

/** A message of the wire, or null: anything else is dropped. */
export function readMessage(text: string): Record<string, unknown> & { k: string } | null {
  try {
    const m = JSON.parse(text) as unknown;
    return m && typeof m === 'object' && !Array.isArray(m) && typeof (m as { k?: unknown }).k === 'string' ? m as Record<string, unknown> & { k: string } : null;
  } catch { return null; }
}
