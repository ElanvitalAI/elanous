// One non-waiting SQLite writer per PR. The OS drops the transaction on process loss.
// While held, re-read the winner's durable hand lease or placed batch before writing.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cellWriterLeasePath } from '../../nexus/cell-writer-lease.js';
import { loadRepairYieldPolicy, repairTargetPr } from './repair-cells.js';

export function reserveRepair(root: string, pr: number, path = cellWriterLeasePath(root)) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(`${path}.repair-${pr}.sqlite`);
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    // The conductor dispatches asynchronously. Its existing ledger carries the
    // reservation past launch, until harvest or refusal, across all boards.
    const ledger = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json');
    if (existsSync(ledger)) {
      const { goals } = JSON.parse(readFileSync(ledger, 'utf8')) as {
        goals?: Record<string, { status: string; askRunId?: string }>;
      };
      const policy = loadRepairYieldPolicy();
      if (Object.entries(goals ?? {}).some(([id, g]) => !g.askRunId && ['placed', 'ship'].includes(g.status)
        && repairTargetPr(id, policy) === pr)) {
        db.close();
        return null;
      }
    }
    return { [Symbol.dispose]() { db.close(); } };
  } catch (e) {
    db.close();
    if ((e as { code?: string }).code === 'SQLITE_BUSY') return null;
    throw e;
  }
}
