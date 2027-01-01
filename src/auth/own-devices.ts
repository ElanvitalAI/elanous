// HQ-OWN-DEVICES — a browser of the owner's own device inside the private network comes back into the headquarters without the company sign-in (CEO
// 2027-01-01: no fresh finger, no idle lock on his own devices). The headquarters' own list names the device; this file remembers the browser that came
// in there once with the company account. Only hashes are kept, each device is ended alone, and the secret is worth nothing from another device.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import limits from '../../graphs/policies/own-devices.yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { debug } from '../debug/log.js';

interface Kept { readonly id: string; readonly hash: string; readonly device: string; readonly name: string; readonly createdAt: string; lastUsedAt: string }
export type OwnDevice = Omit<Kept, 'hash'>;
interface Where { readonly dir?: string; readonly now?: number }

const pathOf = (dir: string): string => join(dir, 'own-devices.json');
const hashOf = (secret: string): Buffer => createHash('sha256').update(secret).digest();
const info = ({ hash: _hash, ...row }: Kept): OwnDevice => row;
const stays = (row: Kept, now: number): boolean => Date.parse(row.lastUsedAt) + limits.unused_ms > now;

/** The content of an owner-only file; null = there is none. One that others can read is refused. */
export function readOwnerFile(path: string): unknown {
  let text: string;
  try {
    const file = lstatSync(path);
    if (!file.isFile() || (process.platform !== 'win32' && (file.mode & 0o077) !== 0)) throw new Error(`${basename(path)} must be a private regular file (0600)`);
    text = readFileSync(path, 'utf8');
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  return JSON.parse(text) ?? {};
}

/** No file = nobody yet. A file that others can read, or that is broken, lets nobody in. */
function read(dir: string): Kept[] {
  const file = readOwnerFile(pathOf(dir));
  if (file === null) return [];
  const rows = (file as { devices?: unknown }).devices;
  if (!Array.isArray(rows)) throw new Error('own-devices.json is malformed');
  return (rows as Kept[]).filter((row) => !!row && /^[a-f0-9]{64}$/u.test(String(row.hash)) && [row.id, row.device, row.name, row.createdAt, row.lastUsedAt].every((v) => typeof v === 'string'));
}

/** One writer at a time, and never half a file: several programs of the headquarters write these small lists. */
export function changeOwnerFile<T>(path: string, step: () => { readonly next: unknown; readonly out: T }): T {
  const lock = `${path}.lock`, until = Date.now() + limits.lock_wait_ms;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let held = -1;
  while (held < 0) {
    try { held = openSync(lock, 'wx', 0o600); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > until) throw new Error('the list of own devices is being changed; try again');
      try { if (Date.now() - statSync(lock).mtimeMs > limits.lock_wait_ms) { unlinkSync(lock); continue; } } catch { continue; }
      Bun.sleepSync(20); // wait-reason: another program writes the same small file for a moment
    }
  }
  try {
    const { next, out } = step(), half = `${path}.${process.pid}.tmp`;
    writeFileSync(half, JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(half, path);
    return out;
  } finally { closeSync(held); try { unlinkSync(lock); } catch { /* gone already */ } }
}
function change<T>(where: Where, step: (rows: Kept[], now: number) => { readonly rows: Kept[]; readonly out: T }): T {
  const dir = where.dir ?? getElanousConfigDir(), now = where.now ?? Date.now();
  return changeOwnerFile(pathOf(dir), () => { const { rows, out } = step(read(dir).filter((row) => stays(row, now)), now); return { next: { devices: rows }, out }; });
}

/** Called right after the company sign-in on a listed device, and nowhere else. */
export function rememberOwnDevice(device: string, name: string, where: Where = {}): { readonly secret: string; readonly row: OwnDevice } {
  const secret = randomBytes(32).toString('base64url');
  const row = change(where, (rows, now) => {
    const at = new Date(now).toISOString(), made: Kept = { id: randomBytes(4).toString('hex'), hash: hashOf(secret).toString('hex'), device, name, createdAt: at, lastUsedAt: at };
    const same = rows.filter((one) => one.device === device);
    const over = new Set(same.slice(0, Math.max(0, same.length - limits.most_per_device + 1)));
    return { rows: [...rows.filter((one) => !over.has(one)), made], out: info(made) };
  });
  debug.log('auth.own-device', 'remembered', { id: row.id, device });
  return { secret, row };
}

/** The remembered browser on exactly this device, now. */
export function matchOwnDevice(secret: string, device: string, where: Where = {}): OwnDevice | null {
  const now = where.now ?? Date.now();
  let row: Kept | undefined;
  try { row = read(where.dir ?? getElanousConfigDir()).find((one) => one.device === device && stays(one, now) && timingSafeEqual(hashOf(secret), Buffer.from(one.hash, 'hex'))); } catch { return null; }
  if (!row) return null;
  if (now - Date.parse(row.lastUsedAt) >= limits.used_note_ms) {
    try { change(where, (rows) => { for (const one of rows) if (one.id === row.id) one.lastUsedAt = new Date(now).toISOString(); return { rows, out: null }; }); }
    catch (error) { debug.log('auth.own-device', 'use-not-noted', { id: row.id, error: String(error) }); }
  }
  return info(row);
}

export const listOwnDevices = (where: Where = {}): OwnDevice[] => read(where.dir ?? getElanousConfigDir()).filter((row) => stays(row, where.now ?? Date.now())).map(info);

export function endOwnDevice(id: string, where: Where = {}): boolean {
  const ended = change(where, (rows) => ({ rows: rows.filter((row) => row.id !== id), out: rows.some((row) => row.id === id) }));
  debug.log('auth.own-device', 'ended', { id, ended });
  return ended;
}
