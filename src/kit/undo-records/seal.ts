import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Measurement } from './assessment.js';

type Sealed = Measurement & { readonly seal: string };

// JSON round-trip gives the same treatment of undefined and array entries as the stored line.
function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort)
    : v !== null && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, x]) => [k, sort(x)]))
      : v;
  return JSON.stringify(sort(JSON.parse(JSON.stringify(value))));
}
function digest(key: Buffer, record: Measurement): Buffer {
  const { seal: _seal, ...body } = record as Measurement & { seal?: unknown };
  return createHmac('sha256', key).update(canonical(body)).digest();
}
function keyAt(root: string): Buffer | null {
  try {
    const key = readFileSync(join(root, 'undo-records', 'seal.key'));
    if (key.length !== 32) throw new Error('invalid undo record seal key');
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Install a complete key once; another concurrent creator may win the link. */
function ensureKey(root: string): Buffer {
  const existing = keyAt(root);
  if (existing) return existing;
  const dir = join(root, 'undo-records');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.seal-${randomBytes(16).toString('hex')}`);
  writeFileSync(temp, randomBytes(32), { mode: 0o600, flag: 'wx' });
  try {
    try { linkSync(temp, join(dir, 'seal.key')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  } finally { unlinkSync(temp); }
  const key = keyAt(root);
  if (!key) throw new Error('undo record seal key disappeared');
  return key;
}

export function sealRecord(stateRoot: string, record: Measurement): Sealed {
  return { ...record, seal: digest(ensureKey(stateRoot), record).toString('hex') };
}

export function sealedOnly(stateRoot: string, records: readonly Measurement[]): { records: Sealed[]; unsealed: number } {
  const key = keyAt(stateRoot);
  const accepted: Sealed[] = [];
  for (const record of records) {
    const seal = (record as Measurement & { seal?: unknown })?.seal;
    if (!key || typeof seal !== 'string' || !/^[0-9a-f]{64}$/u.test(seal)) continue;
    const actual = Buffer.from(seal, 'hex');
    if (timingSafeEqual(actual, digest(key, record))) accepted.push(record as Sealed);
  }
  return { records: accepted, unsealed: records.length - accepted.length };
}
