// The devices a person let in: `devices.json`, a private file. Only the hash of a device's key is kept (the same way as design-link.ts).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isScreenPlace, type ScreenPlace } from './screen-place.js';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectionStore } from './connection-store.js';
import { deserializeDaemonKeyPair, generateDaemonKeyPair, serializeDaemonKeyPair, type DaemonKeyPair, type SerializedDaemonKeyPair } from '../relay/channel.js';
import { comeBackTicket, keyHash as hashOf, RIGHTS, SHARED_KINDS, type DeviceKind, type Right } from './wire.js';

const KEY = /^edv_[A-Za-z0-9_-]{43}$/u, DAY = 86_400_000;
export const DEVICES_MOST = 20; // not-policy: more small screens than one home has
export const UNUSED_DAYS = 90; // not-policy: a device nobody turned on for three months joins again
export const UNUSED_OUTSIDE_DAYS = 7; // not-policy: a key that works from anywhere is forgotten sooner than one that works at home only
const SAYS_KEPT = 50; // not-policy: long enough for a sentence sent again after a break

export interface DeviceRights { readonly may: readonly Right[]; readonly shared: boolean; readonly titles: boolean; readonly answers: boolean }
export interface Device extends DeviceRights {
  readonly id: string; readonly hash: string; /** It joined through the relay and may come back that way. */ readonly outside?: true; readonly name: string; readonly kind: DeviceKind; readonly createdAt: string; readonly lastSeen: string; readonly awaySince?: string;
  /** Sentences already started from here: the device's own number → the work it became. */
  readonly says?: readonly (readonly [string, string])[];
  readonly place?: ScreenPlace;
}

export function rightsFor(kind: DeviceKind, wish: Partial<DeviceRights> = {}): DeviceRights {
  const shared = wish.shared ?? SHARED_KINDS.includes(kind), titles = wish.titles ?? !shared;
  return { may: RIGHTS.filter((r) => (wish.may ?? (shared ? ['see'] : ['see', 'say'])).includes(r)), shared, titles, answers: titles && (wish.answers ?? !shared) };
}

const file = (dir: string): string => join(dir, 'devices.json');
function read(dir: string): Device[] {
  try {
    const st = lstatSync(file(dir));
    if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077) !== 0)) throw new Error('the list of devices must be a private file');
    const parsed: unknown = JSON.parse(readFileSync(file(dir), 'utf8'));
    const kept = parsed && typeof parsed === 'object' ? (parsed as { devices?: unknown }).devices : undefined;
    const valid = (d: unknown): d is Device => !!d && typeof d === 'object' && /^[a-f0-9]{64}$/u.test(String((d as Device).hash)) && Array.isArray((d as Device).may);
    if (!Array.isArray(kept) || !kept.every(valid)) throw new Error('the list of devices cannot be read');
    return kept;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
function change<T>(dir: string, step: (devices: Device[]) => { readonly devices: readonly Device[]; readonly out: T }): T {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = `${file(dir)}.lock`;
  let hand: number;
  try { hand = openSync(lock, 'wx', 0o600); } catch { throw new Error('another command is changing the list of devices: try again'); }
  try {
    const { devices, out } = step(read(dir)), half = `${file(dir)}.${process.pid}.tmp`;
    writeFileSync(half, JSON.stringify({ devices }, null, 2), { mode: 0o600 });
    renameSync(half, file(dir));
    return out;
  } finally { closeSync(hand); unlinkSync(lock); }
}

/** This Elanous's own key for its devices, made once and kept in a private file. A broken file is an error, never quietly a new key: every device would stop knowing us. */
export async function doorKeys(dir: string): Promise<DaemonKeyPair> {
  const path = join(dir, 'device-door-key.json');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { writeFileSync(path, JSON.stringify(serializeDaemonKeyPair(await generateDaemonKeyPair())), { mode: 0o600, flag: 'wx' }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const st = lstatSync(path);
  if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077) !== 0)) throw new Error('the key of the device door must be a private file');
  const kept = await deserializeDaemonKeyPair(JSON.parse(readFileSync(path, 'utf8')) as SerializedDaemonKeyPair);
  if (!kept.ok) throw new Error('the key of the device door cannot be read');
  return kept.value;
}

export function createDeviceList(dir: string, now: () => number = Date.now) {
  const inUse = (d: Device): boolean => now() - Date.parse(d.lastSeen) < (d.outside ? UNUSED_OUTSIDE_DAYS : UNUSED_DAYS) * DAY;
  return {
    connections: connectionStore(dir),
    list: (): Omit<Device, 'hash' | 'says'>[] => read(dir).filter(inUse).map(({ hash: _hash, says: _says, ...rest }) => rest),
    /** The key is only in this answer. */
    add(name: string, kind: DeviceKind, rights: DeviceRights, outside = false): { readonly id: string; readonly key: string } | null {
      const key = `edv_${randomBytes(32).toString('base64url')}`, id = randomBytes(6).toString('hex'), at = new Date(now()).toISOString();
      return change(dir, (all) => {
        const devices = all.filter(inUse);
        return devices.length >= DEVICES_MOST ? { devices, out: null } : { devices: [...devices, { id, hash: hashOf(key), name, kind, ...(outside ? { outside: true as const } : {}), ...rights, createdAt: at, lastSeen: at }], out: { id, key } };
      });
    },
    byKey(id: unknown, key: unknown): Device | null {
      if (typeof id !== 'string' || typeof key !== 'string' || !KEY.test(key)) return null;
      const hash = Buffer.from(hashOf(key));
      return read(dir).find((d) => d.id === id && timingSafeEqual(Buffer.from(d.hash), hash) && inUse(d)) ?? null;
    },
    /** The tickets of the devices that may come back through the relay. */
    comeBack: (): string[] => read(dir).filter((d) => d.outside && inUse(d)).map((d) => comeBackTicket(d.hash)),
    get: (id: string): Device | null => read(dir).find((d) => d.id === id && inUse(d)) ?? null,
    seen: (id: string): void => change(dir, (all) => ({ devices: all.map((d) => d.id === id ? { ...d, lastSeen: new Date(now()).toISOString(), awaySince: undefined } : d), out: undefined })),
    away: (id: string): void => change(dir, (all) => ({ devices: all.map((d) => d.id === id ? { ...d, awaySince: new Date(now()).toISOString() } : d), out: undefined })),
    set: (id: string, next: { readonly name?: string; readonly place?: ScreenPlace } & Partial<DeviceRights>): boolean => change(dir, (all) => ({
      devices: all.map((d) => d.id === id ? { ...d, ...(next.name ? { name: next.name } : {}), ...(isScreenPlace(next.place) ? { place: next.place } : {}), ...rightsFor(d.kind, { ...d, ...next }) } : d), out: all.some((d) => d.id === id) })),
    said: (id: string, say: string, run: string): void => change(dir, (all) => ({ devices: all.map((d) => d.id === id ? { ...d, says: [...(d.says ?? []), [say, run] as const].slice(-SAYS_KEPT) } : d), out: undefined })),
    end: (id: string): boolean => change(dir, (all) => ({ devices: all.filter((d) => d.id !== id), out: all.some((d) => d.id === id) })),
  };
}
export type DeviceList = ReturnType<typeof createDeviceList>;
