// HQ-LETS-A-DEVICE-IN — a new device of the owner's own, inside the private network, is confirmed once by his finger on a device that the headquarters'
// outside door already knows (CEO 2027-01-01: «1회 QR 로 확인»). The new device shows a QR and a number; the phone shows the device and the same number and asks
// for the finger; only then is the device written down here. The company sign-in alone writes nothing. 관측 = `auth.let-in` lines · 판단 근거 = this one file ·
// 인계 = `eln token end-device`: the device, its remembered browsers and its keys end together.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import limits from '../../graphs/policies/own-devices.yaml';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { changeOwnerFile, readOwnerFile } from './own-devices.js';

export interface NewDevice { readonly device: string; readonly name: string; readonly system: string }
interface Asking extends NewDevice { readonly code: string; readonly browser: string; readonly number: string; readonly until: number; readonly yes: boolean }
export interface LetIn extends NewDevice { readonly at: string; /** Whose finger said yes. */ readonly by: string }
interface Lists { readonly asking: readonly Asking[]; readonly devices: readonly LetIn[] }
interface Where { readonly dir?: string; readonly now?: number }

const pathOf = (where: Where): string => join(where.dir ?? getElanousConfigDir(), 'own-devices-let-in.json');
const hashOf = (secret: string): string => createHash('sha256').update(secret).digest('hex');
const same = (hash: string, secret: string): boolean => timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(hashOf(secret), 'hex'));
const words = (row: unknown, keys: readonly string[]): boolean => !!row && keys.every((key) => typeof (row as Record<string, unknown>)[key] === 'string');
const line = (text: string): string => text.replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').trim().slice(0, limits.name_characters);
export const LET_IN_CODE = /^hql_[A-Za-z0-9_-]{43}$/u;

/** Throws when the file is not to be trusted. */
function read(where: Where): Lists {
  const file = readOwnerFile(pathOf(where)) as { asking?: unknown; devices?: unknown } | null;
  if (file === null) return { asking: [], devices: [] };
  const { asking, devices } = file, now = where.now ?? Date.now(), hash = /^[a-f0-9]{64}$/u;
  if (!Array.isArray(asking) || !Array.isArray(devices) || !devices.every((row) => words(row, ['device', 'name', 'system', 'at', 'by']))
    || !asking.every((row) => words(row, ['device', 'name', 'system', 'code', 'browser', 'number']) && hash.test(row.code) && hash.test(row.browser) && Number.isFinite(row.until) && typeof row.yes === 'boolean')) throw new Error('own-devices-let-in.json is malformed');
  return { asking: (asking as Asking[]).filter((row) => row.until > now), devices: devices as LetIn[] };
}
const change = <T>(where: Where, step: (lists: Lists) => { readonly next: Lists; readonly out: T }): T => changeOwnerFile(pathOf(where), () => step(read(where)));
const reading = <T>(where: Where, otherwise: T, step: (lists: Lists) => T): T => {
  try { return step(read(where)); } catch (error) { debug.log('auth.let-in', 'not-read', { error: String(error) }, { level: 'warn' }); return otherwise; }
};

/** The code is for the QR, the browser's secret for its cookie; both only in this answer. A device that asks again begins anew. */
export function askToComeIn(who: NewDevice, where: Where = {}): { readonly code: string; readonly browser: string; readonly number: string; readonly until: number } {
  const code = `hql_${randomBytes(32).toString('base64url')}`, browser = randomBytes(32).toString('base64url'), number = String(randomInt(100, 1000)), until = (where.now ?? Date.now()) + limits.ask_ms;
  const row: Asking = { device: who.device, name: line(who.name) || '?', system: line(who.system), code: hashOf(code), browser: hashOf(browser), number, until, yes: false };
  change(where, (lists) => ({ next: { ...lists, asking: [...lists.asking.filter((one) => one.device !== who.device), row].slice(-limits.asking_most) }, out: undefined }));
  debug.log('auth.let-in', 'asks', { device: who.device });
  return { code, browser, number, until };
}
const withCode = (lists: Lists, code: unknown): Asking | undefined => (typeof code === 'string' && LET_IN_CODE.test(code) ? lists.asking.find((row) => !row.yes && same(row.code, code)) : undefined);
/** What the phone shows before the finger. */
export const whoAsks = (code: unknown, where: Where = {}): { readonly name: string; readonly system: string; readonly number: string } | null =>
  reading(where, null, (lists) => { const row = withCode(lists, code); return row ? { name: row.name, system: row.system, number: row.number } : null; });
/** Called after the finger, and nowhere else. The code is over with it. */
export function letIn(code: unknown, by: string, where: Where = {}): LetIn | null {
  const made = change(where, (lists) => {
    const row = withCode(lists, code);
    if (!row) return { next: lists, out: null };
    const device: LetIn = { device: row.device, name: row.name, system: row.system, at: new Date(where.now ?? Date.now()).toISOString(), by };
    return { next: { asking: lists.asking.map((one) => (one === row ? { ...one, yes: true } : one)), devices: [...lists.devices.filter((one) => one.device !== row.device), device] }, out: device };
  });
  debug.log('auth.let-in', made ? 'let-in' : 'refused', made ? { device: made.device, by } : {});
  return made;
}
/** The browser that showed the QR, on that very device: in once the finger said yes. `over` = no such question, or its time is up. */
export function answerFor(browser: string, device: string, where: Where = {}): 'yes' | 'waiting' | 'over' {
  const row = reading(where, undefined, (lists) => lists.asking.find((one) => one.device === device && same(one.browser, browser)));
  if (!row) return 'over';
  if (!row.yes) return 'waiting';
  change(where, (lists) => ({ next: { ...lists, asking: lists.asking.filter((one) => one.code !== row.code) }, out: undefined }));
  return 'yes';
}
export const isLetIn = (device: string, where: Where = {}): boolean => reading(where, false, (lists) => lists.devices.some((row) => row.device === device));
export const listLetIn = (where: Where = {}): readonly LetIn[] => read(where).devices;
export function endLetIn(device: string, where: Where = {}): boolean {
  if (!isLetIn(device, where)) return false;
  change(where, (lists) => ({ next: { asking: lists.asking.filter((row) => row.device !== device), devices: lists.devices.filter((row) => row.device !== device) }, out: undefined }));
  debug.log('auth.let-in', 'ended', { device });
  return true;
}
