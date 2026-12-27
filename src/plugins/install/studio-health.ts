import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withLedgerLock } from './plugin-install.js';

interface Health { good?: string; failed?: string; failures: number; restored?: string }
type Book = Record<string, Health>;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?$/;

function read(root: string): Book {
  const path = join(root, 'plugins', 'studio-health.json');
  if (!existsSync(path)) return {};
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid studio health record');
  for (const entry of Object.values(value)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid studio health record');
    const row = entry as Health;
    if (!Number.isInteger(row.failures) || row.failures < 0 || row.failures > 2 ||
      [row.good, row.failed, row.restored].some(v => v !== undefined && (typeof v !== 'string' || !VERSION.test(v)))) throw new Error('Invalid studio health record');
  }
  return value as Book;
}

/** Health changes share the install ledger lock, and the atomic rename survives a killed writer. */
function change<T>(root: string, f: (book: Book) => T): T {
  return withLedgerLock(root, () => {
    const book = read(root);
    const result = f(book);
    const path = join(root, 'plugins', 'studio-health.json');
    const temp = `${path}.${process.pid}.tmp`;
    try { writeFileSync(temp, JSON.stringify(book)); renameSync(temp, path); }
    finally { rmSync(temp, { force: true }); }
    return result;
  });
}
const key = (market: string, name: string) => `${market}/${name}`;

export function studioQuarantinedVersion(root: string, market: string, name: string): string | undefined {
  return withLedgerLock(root, () => {
    const row = read(root)[key(market, name)];
    return row?.restored ? row.failed : undefined;
  });
}
export function studioSucceeded(root: string, market: string, name: string, version: string): void {
  change(root, book => {
    const k = key(market, name);
    const previous = book[k];
    // A late completion from a quarantined version cannot undo a rollback.
    if (previous?.restored && previous.failed === version) return;
    book[k] = previous?.restored === version ? { ...previous, good: version } : { good: version, failures: 0 };
  });
}
export function studioFailed(root: string, market: string, name: string, version: string): string | undefined {
  return change(root, book => {
    const k = key(market, name);
    const row = book[k] ?? { failures: 0 };
    if (row.restored && row.failed === version) return row.restored;
    const failures = row.failed === version ? Math.min(2, row.failures + 1) : 1;
    const restored = failures === 2 && row.good !== version ? row.good : undefined;
    book[k] = { ...(row.good ? { good: row.good } : {}), failed: version, failures, ...(restored ? { restored } : {}) };
    return restored;
  });
}
