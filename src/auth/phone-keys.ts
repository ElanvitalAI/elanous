// The key of one phone. The person at the computer asks for a QR; it holds a code that works once and only for ten minutes. The
// phone changes the code for a key of its own, which stays until the person ends it or the phone stays away for thirty days.
// Whoever holds the key can do what the person at this computer can do; that is why the file holds only hashes, a QR is worth
// nothing afterwards, and each phone is ended alone. A headquarters binds the key to the device its gate saw (`device`).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import limits from '../../graphs/policies/phone-keys.yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { debug } from '../debug/log.js';

export const PHONE_KEY_PREFIX = 'elp_';
const CODE_PREFIX = 'elc_';

interface StoredPhone { id: string; hash: string; name: string; createdAt: string; lastUsedAt: string; device?: string; finger?: string }
interface StoredInvite { id: string; hash: string; expiresAt: string; headquarters?: true; phone?: string }
interface Store { phones: StoredPhone[]; invites: StoredInvite[] }

/** `finger`: this phone holds a key that only its owner's finger opens (finger-proof.ts). */
export interface PhoneInfo { id: string; name: string; createdAt: string; lastUsedAt: string; device?: string; finger?: true }
export interface PhoneInvite { id: string; code: string; expiresAt: string }
interface Where { dir?: string; now?: number }

const pathOf = (dir: string): string => join(dir, 'phone-keys.json');
const hashOf = (secret: string): string => createHash('sha256').update(secret).digest('hex');
const same = (secret: string, hash: string): boolean => timingSafeEqual(Buffer.from(hashOf(secret), 'hex'), Buffer.from(hash, 'hex'));
const info = ({ hash: _hash, finger, ...phone }: StoredPhone): PhoneInfo => ({ ...phone, ...(finger ? { finger: true as const } : {}) });
/** A name comes from the phone: one short line, nothing that could be read as something else. */
const plainName = (value: unknown): string => (typeof value === 'string' ? value : '').replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, limits.name_characters) || 'iPhone';

/** No file = nobody yet. A file that others can read, or that is broken, lets nobody in. */
function read(dir: string): Store {
  let text: string;
  try {
    const file = lstatSync(pathOf(dir));
    if (!file.isFile() || (process.platform !== 'win32' && (file.mode & 0o077) !== 0)) throw new Error('phone keys must be a private regular file (0600)');
    text = readFileSync(pathOf(dir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { phones: [], invites: [] };
    throw error;
  }
  const found = JSON.parse(text) as Partial<Store> | null;
  if (!found || !Array.isArray(found.phones) || !Array.isArray(found.invites)) throw new Error('phone keys are malformed');
  const right = (row: { id?: unknown; hash?: unknown }): boolean => !!row && typeof row.id === 'string' && /^[a-f0-9]{64}$/u.test(String(row.hash));
  return { phones: found.phones.filter(right), invites: found.invites.filter(right) };
}

function change<T>(dir: string, now: number, step: (store: Store) => T): T {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = `${pathOf(dir)}.lock`, until = Date.now() + limits.lock_wait_ms;
  let held = -1;
  while (held < 0) {
    try { held = openSync(lock, 'wx', 0o600); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > until) throw new Error('the phone keys are being changed; try again');
      // Left by a program that ended in the middle: a change takes milliseconds.
      try { if (Date.now() - statSync(lock).mtimeMs > limits.lock_wait_ms) { unlinkSync(lock); continue; } } catch { continue; }
      Bun.sleepSync(20); // wait-reason: another program writes the same small file for a moment
    }
  }
  try {
    const store = read(dir), before = JSON.stringify(store);
    store.phones = store.phones.filter((phone) => stays(phone, now));
    store.invites = store.invites.filter((invite) => Date.parse(invite.expiresAt) + limits.invite_ms > now); // kept a little so that the screen can say what became of it
    const answer = step(store);
    if (JSON.stringify(store) !== before) {
      const next = `${pathOf(dir)}.${process.pid}.tmp`;
      writeFileSync(next, JSON.stringify(store, null, 2), { mode: 0o600 });
      renameSync(next, pathOf(dir));
    }
    return answer;
  } finally { closeSync(held); try { unlinkSync(lock); } catch { /* gone already */ } }
}

const stays = (phone: StoredPhone, now: number): boolean => Date.parse(phone.lastUsedAt) + limits.unused_ms > now;

/** Only the command on this computer calls this: there is no route that makes a code. */
export function makePhoneInvite(where: Where & { headquarters?: boolean } = {}): PhoneInvite {
  const now = where.now ?? Date.now(), code = `${CODE_PREFIX}${randomBytes(32).toString('base64url')}`, id = randomBytes(4).toString('hex');
  const expiresAt = new Date(now + limits.invite_ms).toISOString();
  change(where.dir ?? getElanousConfigDir(), now, (store) => {
    // One QR at a time: a new one takes the place of the one before.
    store.invites = store.invites.filter((invite) => invite.phone);
    store.invites.push({ id, hash: hashOf(code), expiresAt, ...(where.headquarters ? { headquarters: true as const } : {}) });
  });
  debug.log('auth.phone-key', 'invited', { id, headquarters: !!where.headquarters, expiresAt });
  return { id, code, expiresAt };
}

/** Once. `device` = the device the headquarters' gate saw; a code made there opens nowhere else, and one made elsewhere not there. */
export function claimPhoneInvite(code: string, name: unknown, where: Where & { device?: string; finger?: string } = {}): { key: string; phone: PhoneInfo } | null {
  if (typeof code !== 'string' || !code.startsWith(CODE_PREFIX)) return null;
  const now = where.now ?? Date.now(), key = `${PHONE_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  const made = change(where.dir ?? getElanousConfigDir(), now, (store) => {
    const invite = store.invites.find((row) => same(code, row.hash) && !row.phone && Date.parse(row.expiresAt) > now && !!row.headquarters === !!where.device);
    if (!invite) return null;
    const at = new Date(now).toISOString();
    const phone: StoredPhone = { id: randomBytes(4).toString('hex'), hash: hashOf(key), name: plainName(name), createdAt: at, lastUsedAt: at, ...(where.device ? { device: where.device } : {}), ...(where.finger ? { finger: where.finger } : {}) };
    invite.phone = phone.id;
    // The same device again: its new key takes the place of the old one.
    if (where.device) store.phones = store.phones.filter((row) => row.device !== where.device);
    store.phones.push(phone);
    return info(phone);
  });
  debug.log('auth.phone-key', made ? 'claimed' : 'refused', made ? { id: made.id, device: made.device } : {});
  return made && { key, phone: made };
}

/** Whose key is it, now? A key bound to a device is worth nothing without the gate saying that this device asks. */
export function matchPhoneKey(key: unknown, where: Where & { device?: string } = {}): PhoneInfo | null {
  if (typeof key !== 'string' || !key.startsWith(PHONE_KEY_PREFIX)) return null;
  const dir = where.dir ?? getElanousConfigDir(), now = where.now ?? Date.now();
  let phone: StoredPhone | undefined;
  try { phone = read(dir).phones.find((row) => same(key, row.hash)); } catch { return null; }
  if (!phone || !stays(phone, now) || (phone.device !== undefined && phone.device !== where.device)) return null;
  used(phone, dir, now);
  return info(phone);
}

/** For a program that checks who answered it (`authVerify` of src/hitl/confirm.ts). The gate compared the device when the answer came in, so only the key counts here. */
export function phoneOfAnswer(key: string, where: Where = {}): PhoneInfo | null {
  if (!key.startsWith(PHONE_KEY_PREFIX)) return null;
  const now = where.now ?? Date.now();
  try { const phone = read(where.dir ?? getElanousConfigDir()).phones.find((row) => same(key, row.hash)); return phone && stays(phone, now) ? info(phone) : null; } catch { return null; }
}

/** The public half of the key that the finger of this phone's owner opens. */
export function phoneFinger(id: string, where: Where = {}): string | undefined {
  try { return read(where.dir ?? getElanousConfigDir()).phones.find((phone) => phone.id === id && stays(phone, where.now ?? Date.now()))?.finger; } catch { return undefined; }
}
/** Once, for a phone bound to this device: a key that is there is never replaced here. */
export function setPhoneFinger(id: string, finger: string, where: Where & { device: string }): boolean {
  return change(where.dir ?? getElanousConfigDir(), where.now ?? Date.now(), (store) => {
    const phone = store.phones.find((row) => row.id === id);
    if (!phone || phone.finger || phone.device !== where.device) return false;
    phone.finger = finger;
    return true;
  });
}

/** «Used today» is all that is needed for the thirty days: the file is written at most once an hour. */
function used(phone: StoredPhone, dir: string, now: number): void {
  if (now - Date.parse(phone.lastUsedAt) < limits.used_note_ms) return;
  try {
    change(dir, now, (store) => { const row = store.phones.find(({ id }) => id === phone.id); if (row) row.lastUsedAt = new Date(now).toISOString(); });
  } catch (error) { debug.log('auth.phone-key', 'use-not-noted', { id: phone.id, error: String(error) }); }
}

export function listPhones(where: Where = {}): PhoneInfo[] {
  const now = where.now ?? Date.now();
  return read(where.dir ?? getElanousConfigDir()).phones.filter((phone) => stays(phone, now)).map(info);
}

export function endPhone(id: string, where: Where = {}): boolean {
  const ended = change(where.dir ?? getElanousConfigDir(), where.now ?? Date.now(), (store) => {
    const before = store.phones.length;
    store.phones = store.phones.filter((phone) => phone.id !== id);
    return store.phones.length < before;
  });
  debug.log('auth.phone-key', 'ended', { id, ended });
  return ended;
}

/** What became of a QR: it waits, a phone used it, or it is over. */
export function phoneInviteState(id: string, where: Where = {}): { state: 'waiting' | 'over' } | { state: 'connected'; phone: PhoneInfo } {
  const store = read(where.dir ?? getElanousConfigDir()), invite = store.invites.find((row) => row.id === id);
  const phone = invite?.phone && store.phones.find((row) => row.id === invite.phone);
  if (phone) return { state: 'connected', phone: info(phone) };
  return { state: invite && !invite.phone && Date.parse(invite.expiresAt) > (where.now ?? Date.now()) ? 'waiting' : 'over' };
}

/** The QR left the screen: its code is over at once. */
export function dropPhoneInvite(id: string, where: Where = {}): void {
  change(where.dir ?? getElanousConfigDir(), where.now ?? Date.now(), (store) => { store.invites = store.invites.filter((invite) => invite.id !== id || !!invite.phone); });
}

// A connection that is already open ends with its key too.
const open = new Map<object, { key: string; device?: string; dir?: string; close: () => void }>();
let looking: ReturnType<typeof setInterval> | undefined;

/** Calls `close` as soon as the key is no longer good. The answer takes the connection off the list again. */
export function endsWithPhoneKey(key: string, close: () => void, where: { dir?: string; device?: string } = {}): () => void {
  const mark = {};
  open.set(mark, { key, close, ...where });
  looking ??= setInterval(() => { // wait-reason: the key is ended by another program; the open connections follow within seconds
    for (const [at, row] of [...open]) if (!matchPhoneKey(row.key, row)) { open.delete(at); try { row.close(); } catch { /* closed already */ } }
    if (!open.size) { clearInterval(looking); looking = undefined; }
  }, limits.look_ms);
  looking.unref?.();
  return () => { open.delete(mark); };
}
