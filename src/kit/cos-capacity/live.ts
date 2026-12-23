import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { acquireTickLock } from '../tick-lock/index.js';
import { intakeLedgerRow, type IntakeInput, type IntakeRow } from './index.js';

export function readIntake(root: string): IntakeRow[] {
  try {
    return readFileSync(join(root, 'cos', 'intake.jsonl'), 'utf8').split('\n')
      .filter(line => line.trim()).map(line => JSON.parse(line) as IntakeRow);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Null keeps the producer's original delivery path. A successful return always has a durable decision. */
export function recordIntake(root: string, input: IntakeInput): IntakeRow | null {
  const dir = join(root, 'cos');
  try {
    mkdirSync(dir, { recursive: true });
    const lock = acquireTickLock(dir);
    if (lock.held) throw new Error('intake ledger busy');
    try {
      const history = readIntake(root);
      const existing = history.find(row => row.id === input.id);
      if (existing) return existing;
      const map = loadLiaisonMap();
      if (!map) throw new Error('liaison map unavailable');
      const row = intakeLedgerRow(input, history, map, input.at);
      const path = join(dir, 'intake.jsonl');
      // A valid final JSON record need not have a newline. Separate it before appending.
      let separator = '';
      try {
        const contents = readFileSync(path, 'utf8');
        if (contents && !contents.endsWith('\n')) separator = '\n';
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      appendFileSync(path, separator + JSON.stringify(row) + '\n');
      return row;
    } finally {
      lock.release();
    }
  } catch (error) {
    debug.log('cos', 'cos.intake.fail-open', { id: input.id, reason: String(error) }, { level: 'warn' });
    return null;
  }
}
