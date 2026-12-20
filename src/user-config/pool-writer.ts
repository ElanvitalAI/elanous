// Write-ahead ownership under <config>.lock. Either side of the config rename can
// survive interruption. Only the row matching the published file can authorize a
// restore. Whole-file replacements (including stale copies) have no matching row.
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export type OwnedCaps = Readonly<Record<string, number | null>>;
export interface PoolWrite {
  readonly id: string;
  readonly writer: 'guardian' | 'other';
  readonly spec: string;
  readonly caps: OwnedCaps;
}
export interface PoolSnapshot {
  readonly version: string;
  readonly row: PoolWrite | null;
}
export interface GateCommit {
  readonly expected: PoolSnapshot;
  readonly id: string;
  readonly caps: OwnedCaps;
}

function version(path: string): string {
  const s = statSync(path, { bigint: true });
  return [s.dev, s.ino, s.birthtimeNs, s.mtimeNs, s.size].join('/');
}

const ledger = (path: string) => path + '.pod-pool-writers.json';

export function poolSnapshot(path: string, spec: unknown): PoolSnapshot {
  const file = version(path);
  try {
    const rows = JSON.parse(readFileSync(ledger(path), 'utf8')) as PoolSnapshot[];
    const row = rows.find(r => r.version === file)?.row;
    if (row && typeof row.id === 'string' && row.spec === spec && typeof spec === 'string'
      && (row.writer === 'guardian' || row.writer === 'other')
      && row.caps && typeof row.caps === 'object' && !Array.isArray(row.caps)
      && Object.values(row.caps).every(c => c === null || (Number.isSafeInteger(c) && c > 0))) {
      return { version: file, row };
    }
  } catch { /* missing or unreadable evidence never grants ownership */ }
  return { version: file, row: null };
}

export function stagePoolWrite(path: string, tmp: string, previous: PoolSnapshot, row: PoolWrite): void {
  const dest = ledger(path);
  const stage = dest + '.' + randomUUID();
  const fd = openSync(stage, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify([previous, { version: version(tmp), row }]));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(stage, dest);
  const dir = openSync(dirname(path), 'r');
  try { fsyncSync(dir); } finally { closeSync(dir); }
}
