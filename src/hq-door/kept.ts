// HQ-DOOR-KEPT — what the outside door of a headquarters keeps on this computer: whether it is open, the public halves of the owner's passkeys, and the
// hash of the one-time code for a new device. One owner-only file; a file that others can read, or that is broken, keeps the door shut.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import limits from '../../graphs/policies/hq-door.yaml';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { validateRelayUrl } from '../relay/relay-url.js';
import type { Passkey } from './passkey.js';

export interface DoorDevice extends Passkey { readonly short: string; readonly name: string; readonly joinedAt: string }
/** `host`: the one address. `relay`: through which it is reached. `folder`: the one project. `endedAt`: every session from before is over.
 *  `parts`: what besides Design is open (graphs/policies/hq-outside.yaml); none until the owner says so here. */
export interface DoorKept { readonly open: boolean; readonly parts: readonly string[]; readonly host: string; readonly relay: string; readonly folder: string; readonly endedAt: string; readonly devices: readonly DoorDevice[]; readonly join: { readonly hash: string; readonly until: string } | null }

export const HQ_DOOR_FILE = 'hq-door.json';
const SHUT: DoorKept = { open: false, parts: [], host: '', relay: '', folder: '', endedAt: new Date(0).toISOString(), devices: [], join: null };
const fileOf = (dir: string): string => join(dir, HQ_DOOR_FILE);
const hashOf = (code: string): string => createHash('sha256').update(code).digest('hex');
const isDevice = (row: unknown): row is DoorDevice => { const d = row as Partial<DoorDevice> | null; return !!d && [d.id, d.x, d.y, d.short, d.name, d.joinedAt].every((v) => typeof v === 'string' && v !== ''); };
export const goodHost = (host: unknown): host is string => typeof host === 'string' && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u.test(host);

/** Throws when the file is not to be trusted. */
export function readKept(dir = getElanousConfigDir()): DoorKept {
  let text: string;
  try {
    const st = lstatSync(fileOf(dir));
    if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077) !== 0)) throw new Error('hq-door.json must be a private file (0600)');
    text = readFileSync(fileOf(dir), 'utf8');
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return SHUT; throw error; }
  const kept = JSON.parse(text) as Partial<DoorKept> | null;
  if (!kept || typeof kept.open !== 'boolean' || !goodHost(kept.host) || typeof kept.folder !== 'string' || typeof kept.relay !== 'string' || !Number.isFinite(Date.parse(String(kept.endedAt)))
    || !Array.isArray(kept.devices) || !kept.devices.every(isDevice)) throw new Error('hq-door.json is malformed');
  const code = kept.join && /^[a-f0-9]{64}$/u.test(String(kept.join.hash)) && Number.isFinite(Date.parse(String(kept.join.until))) ? kept.join : null;
  const parts = Array.isArray(kept.parts) ? kept.parts.filter((p): p is string => typeof p === 'string') : [];
  return { open: kept.open, parts, host: kept.host, relay: kept.relay, folder: kept.folder, endedAt: String(kept.endedAt), devices: kept.devices, join: code };
}

function change<T>(dir: string, step: (kept: DoorKept) => { readonly kept: DoorKept; readonly out: T }): T {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = `${fileOf(dir)}.lock`;
  // Left by a program that ended in the middle: a change takes milliseconds.
  try { if (Date.now() - statSync(lock).mtimeMs > limits.look_ms) unlinkSync(lock); } catch { /* none there */ }
  let held: number;
  try { held = openSync(lock, 'wx', 0o600); } catch { throw new Error('another command is changing the door: try again'); }
  try {
    const { kept, out } = step(readKept(dir)), half = `${fileOf(dir)}.${process.pid}.tmp`;
    writeFileSync(half, JSON.stringify(kept, null, 2), { mode: 0o600 });
    renameSync(half, fileOf(dir));
    return out;
  } finally { closeSync(held); unlinkSync(lock); }
}

/** These are commands on this computer; no address of the door reaches them. */
export function openDoor(host: string, relay: string, folder: string, dir = getElanousConfigDir()): void {
  if (!goodHost(host)) throw new Error('The address is a plain host name, like hq.example.app');
  validateRelayUrl(relay);
  change(dir, (kept) => ({ kept: { ...kept, open: true, host, relay, folder,
    // A passkey is made for one address: with another address nobody has one yet.
    ...(kept.host === host ? {} : { devices: [], join: null }) }, out: undefined }));
  debug.log('hq-door', 'opened', {});
}
export function shutDoor(dir = getElanousConfigDir(), now = Date.now()): void {
  if (readKept(dir).host === '') return;
  change(dir, (kept) => ({ kept: { ...kept, open: false, join: null, endedAt: new Date(now).toISOString() }, out: undefined }));
  debug.log('hq-door', 'shut', {});
}
/** Opens or shuts one part of the headquarters behind the door. Shutting one ends every session, so nothing of it stays under way. */
export function setPart(part: string, on: boolean, dir = getElanousConfigDir(), now = Date.now()): void {
  change(dir, (kept) => ({ kept: { ...kept, parts: [...kept.parts.filter((p) => p !== part), ...(on ? [part] : [])], ...(on ? {} : { endedAt: new Date(now).toISOString() }) }, out: undefined }));
  debug.log('hq-door', 'part', { part, on });
}
export function endAllSessions(dir = getElanousConfigDir(), now = Date.now()): void {
  change(dir, (kept) => ({ kept: { ...kept, endedAt: new Date(now).toISOString() }, out: undefined }));
  debug.log('hq-door', 'all-ended', {});
}
export function endDevice(short: string, dir = getElanousConfigDir()): boolean {
  const ended = change(dir, (kept) => ({ kept: { ...kept, devices: kept.devices.filter((d) => d.short !== short) }, out: kept.devices.some((d) => d.short === short) }));
  debug.log('hq-door', 'device-ended', { device: short, ended });
  return ended;
}
/** The code is only in this answer. A new one takes the place of the one before. */
export function makeJoinCode(dir = getElanousConfigDir(), now = Date.now()): { readonly code: string; readonly until: string } {
  const code = `hqj_${randomBytes(32).toString('base64url')}`, until = new Date(now + limits.join_ms).toISOString();
  change(dir, (kept) => { if (!kept.open) throw new Error('The door is shut: open it first'); return { kept: { ...kept, join: { hash: hashOf(code), until } }, out: undefined }; });
  debug.log('hq-door', 'code-made', { until });
  return { code, until };
}
const fits = (kept: DoorKept, code: unknown, now: number): boolean => !!kept.join && typeof code === 'string' && /^hqj_[A-Za-z0-9_-]{43}$/u.test(code)
  && Date.parse(kept.join.until) > now && timingSafeEqual(Buffer.from(hashOf(code)), Buffer.from(kept.join.hash));
export const goodJoinCode = (code: unknown, dir: string, now: number): boolean => fits(readKept(dir), code, now);
/** The code is over with the passkey it let in, and only then: a browser that could not make one tries again. */
export function joinDevice(code: unknown, passkey: Passkey, name: unknown, dir: string, now: number): DoorDevice | null {
  const plain = (typeof name === 'string' ? name : '').replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').trim().slice(0, 40) || 'browser'; // not-policy: one short line
  const device: DoorDevice = { ...passkey, short: randomBytes(4).toString('hex'), name: plain, joinedAt: new Date(now).toISOString() };
  const joined = change(dir, (kept) => (kept.open && fits(kept, code, now) && !kept.devices.some((d) => d.id === passkey.id)
    ? { kept: { ...kept, join: null, devices: [...kept.devices, device] }, out: true } : { kept, out: false }));
  debug.log('hq-door', joined ? 'device-joined' : 'device-refused', joined ? { device: device.short, shared: passkey.shared } : {});
  return joined ? device : null;
}
