import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { decryptSecretBundle, encryptSecretBundle } from '../nexus/config/secrets/transfer.js';
import { writeBundleNoReplace } from '../cli/credentials-migration-cli.js';
import { deserializeDaemonKeyPair } from '../relay/channel.js';

export interface SpareSource {
  readonly hostname: string;
  readonly port: number;
}

export interface SpareContents {
  readonly version: 1;
  readonly createdAt: number;
  readonly key: string;
  readonly devices: string;
  readonly canDo: string | null;
  readonly guestDay: string | null;
  readonly occasion: string | null;
  readonly door: string | null;
  readonly source?: SpareSource;
}

const DAY = 86_400_000;
const SOURCE_FILE = 'spare-source.json';
const REFUSAL = 'The first computer still answers.';
const decode = (value: string): string => Buffer.from(value, 'base64').toString('utf8');
const isEncodedFile = (value: unknown): value is string => typeof value === 'string' && Buffer.from(value, 'base64').toString('base64') === value;
const isOptionalFile = (value: unknown): value is string | null => value === null || isEncodedFile(value);
const isSpareSource = (value: unknown): value is SpareSource => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as Record<string, unknown>;
  return typeof source.hostname === 'string' && source.hostname.length > 0 && source.hostname.length <= 253
    && typeof source.port === 'number' && Number.isInteger(source.port) && source.port > 0 && source.port <= 65_535;
};

export function markSpareSource(root: string, hostname: string, port: number): void {
  writeAtomic(join(root, 'device-door', SOURCE_FILE), JSON.stringify({ hostname, port }), 0o600);
}

export function clearSpareSource(root: string): void {
  try { unlinkSync(join(root, 'device-door', SOURCE_FILE)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

/** Authenticate and validate before making any changes to this computer. */
export async function openSpareBackup(serialized: string, passphrase: string, now = Date.now()): Promise<SpareContents> {
  if (Buffer.byteLength(serialized) > 2_000_000) throw new Error('The backup file is too large.'); // not-policy: a device list and guest settings fit within two megabytes
  let encoded: string | undefined;
  try { encoded = (await decryptSecretBundle(serialized, passphrase)).secrets['device-spare:manifest']; }
  catch { throw new Error('Incorrect passphrase or damaged backup file.'); }
  let data: unknown;
  try { data = JSON.parse(encoded ?? ''); } catch { throw new Error('The backup file is invalid.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The backup file is invalid.');
  const m = data as Record<string, unknown>;
  if (m.version !== 1 || typeof m.createdAt !== 'number' || !Number.isSafeInteger(m.createdAt) || !isEncodedFile(m.key) || !m.key || !isEncodedFile(m.devices) || !m.devices || !isOptionalFile(m.canDo) || !isOptionalFile(m.guestDay) || !isOptionalFile(m.occasion) || !isOptionalFile(m.door) || (m.source !== undefined && !isSpareSource(m.source))) throw new Error('The backup file is invalid.');
  if (m.createdAt > now || now - m.createdAt > 7 * DAY) throw new Error('The backup is older than seven days or has an invalid date.');
  try {
    const key = JSON.parse(decode(m.key));
    if (!(await deserializeDaemonKeyPair(key)).ok) throw new Error('invalid key');
    const list = JSON.parse(decode(m.devices));
    if (!list || !Array.isArray(list.devices)) throw new Error('invalid device list');
  } catch { throw new Error('The backup file is invalid.'); }
  return { ...m, door: m.door } as unknown as SpareContents;
}

function privateFile(path: string, optional = false, requirePrivate = true): string | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (requirePrivate && process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) throw new Error('Device backup needs private files.');
    return readFileSync(fd).toString('base64');
  } finally { closeSync(fd); }
}

/** Creates only the encrypted artifact; the original files remain untouched. */
export async function makeSpareBackup(dir: string, root: string, destination: string, passphrase: string, now = Date.now()): Promise<void> {
  const lock = join(dir, 'devices.json.lock');
  let fd: number;
  try { fd = openSync(lock, 'wx', 0o600); }
  catch { throw new Error('The device list is being changed; try again.'); }
  let contents: { version: number; createdAt: number; key: string | null; devices: string | null; canDo: string | null; guestDay: string | null; occasion: string | null; door: string | null; source?: SpareSource };
  try {
    const source = privateFile(join(root, 'device-door', SOURCE_FILE), true);
    contents = {
      version: 1,
      createdAt: now,
      key: privateFile(join(dir, 'device-door-key.json')),
      devices: privateFile(join(dir, 'devices.json')),
      canDo: privateFile(join(root, 'device-door', 'can-do.json'), true, false),
      guestDay: privateFile(join(root, 'device-door', 'guest-day-before.json'), true, false),
      occasion: privateFile(join(root, 'occasion.txt'), true, false),
      door: privateFile(join(root, 'device-door', 'device-door.json'), true, false),
      ...(source ? { source: JSON.parse(decode(source)) as SpareSource } : {}),
    };
  } finally { closeSync(fd); unlinkSync(lock); }
  const encrypted = await encryptSecretBundle({ version: 1, secrets: { 'device-spare:manifest': JSON.stringify(contents) } }, passphrase);
  await openSpareBackup(encrypted, passphrase, now);
  writeBundleNoReplace(destination, encrypted);
}

function writeAtomic(path: string, content: string, mode: number): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  try { writeFileSync(temporary, content, { encoding: 'utf8', mode }); renameSync(temporary, path); }
  finally { try { unlinkSync(temporary); } catch { /* already renamed */ } }
}

async function firstComputerAnswers(source: SpareSource | undefined): Promise<boolean> {
  if (!source) return false;
  const host = source.hostname.includes(':') ? `[${source.hostname}]` : source.hostname;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 500);
  try {
    await fetch(`http://${host}:${source.port}/device`, { signal: controller.signal });
    return true;
  } catch { return false; }
  finally { clearTimeout(timeout); }
}

/** Restores the encrypted host state without exposing it or partially replacing the device list. */
export async function useSpareBackup(dir: string, root: string, serialized: string, passphrase: string, now = Date.now()): Promise<void> {
  const contents = await openSpareBackup(serialized, passphrase, now);
  if (await firstComputerAnswers(contents.source)) throw new Error(REFUSAL);
  const lock = join(dir, 'devices.json.lock');
  let fd: number;
  try { fd = openSync(lock, 'wx', 0o600); }
  catch { throw new Error('The device list is being changed; try again.'); }
  try {
    writeAtomic(join(dir, 'device-door-key.json'), decode(contents.key), 0o600);
    writeAtomic(join(dir, 'devices.json'), decode(contents.devices), 0o600);
    const settings: readonly [string, string | null][] = [
      [join(root, 'device-door', 'can-do.json'), contents.canDo],
      [join(root, 'device-door', 'guest-day-before.json'), contents.guestDay],
      [join(root, 'occasion.txt'), contents.occasion],
      [join(root, 'device-door', 'device-door.json'), contents.door],
    ];
    for (const [path, value] of settings) if (value === null) writeAtomic(path, path.endsWith('device-door.json') ? '{"network":null}' : '', 0o600); else writeAtomic(path, decode(value), 0o600);
  } finally { closeSync(fd); unlinkSync(lock); }
}

export function backupFileName(path: string): string { return basename(path); }
