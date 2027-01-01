import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockAsync } from '../../storage/file-lock.js';
import { runAllOnBoth, savePlaybookTable, showPlaybookTable, type AllPlaybookRow, type PlaybookTable } from './pair-all.js';
import type { PlaybookRunner } from './runner.js';

export type NightlyResult =
  | { night: string; state: 'running' }
  | { night: string; state: 'publishing'; rows: AllPlaybookRow[]; previous: PlaybookTable | null; tableId?: string }
  | { night: string; state: 'not-measured'; reason: string }
  | { night: string; state: 'measured'; table: PlaybookTable; changes: NightlyChange[] };
export type NightlyChange = { recipe: string; system: 'windows' | 'mac'; before: string; after: string };

export function changedVerdicts(previous: PlaybookTable | null, current: PlaybookTable): NightlyChange[] {
  if (!previous) return [];
  const old = new Map(previous.rows.map(row => [row.recipe, row]));
  return current.rows.flatMap(row => {
    const prior = old.get(row.recipe);
    if (!prior) return [];
    return (['windows', 'mac'] as const).flatMap(system => {
      const before = prior[system].state, after = row[system].state;
      return ['ok', 'wrong', 'not-measured'].includes(before) && ['ok', 'wrong', 'not-measured'].includes(after) && before !== after
        ? [{ recipe: row.recipe, system, before, after }] : [];
    });
  });
}

export async function nightlyPlaybooks(options: {
  runner: PlaybookRunner;
  night: string;
  finalAttempt: boolean;
  readiness: () => Promise<{ ready: true } | { ready: false; reason: string }>;
  previous: () => PlaybookTable | null;
}): Promise<NightlyResult | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.night)) throw new Error('night must be YYYY-MM-DD');
  const dir = join(options.runner.stateRoot, 'test-playbooks', 'nightly');
  mkdirSync(dir, { recursive: true });
  const lock = await acquireLockAsync(join(dir, `${options.night}.lock`), { breakDeadHolder: true, maxTries: 2 });
  const path = join(dir, `${options.night}.json`);
  const save = (result: NightlyResult) => {
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(result)}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  };
  const publish = (pending: Extract<NightlyResult, { state: 'publishing' }>): NightlyResult => {
    if (pending.tableId) {
      if (!lock.stillHeld()) throw new Error('nightly lock lost; refusing to publish');
      const table = savePlaybookTable(options.runner, pending.rows, pending.tableId);
      const result: NightlyResult = { night: options.night, state: 'measured', table, changes: changedVerdicts(pending.previous, table) };
      save(result);
      return result;
    }
    const tablesDir = join(options.runner.stateRoot, 'test-playbooks', 'tables');
    let names: string[] = [];
    try { names = readdirSync(tablesDir).filter(name => name.endsWith('.json')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const matching = names.flatMap(name => {
      const table = showPlaybookTable(options.runner, name.slice(0, -5));
      return table && JSON.stringify(table.rows) === JSON.stringify(pending.rows) ? [table] : [];
    });
    if (matching.length > 1) throw new Error('multiple tables match an interrupted nightly publication');
    if (!lock.stillHeld()) throw new Error('nightly lock lost; refusing to publish');
    const table = matching[0] ?? savePlaybookTable(options.runner, pending.rows);
    const result: NightlyResult = { night: options.night, state: 'measured', table, changes: changedVerdicts(pending.previous, table) };
    save(result);
    return result;
  };
  try {
    try {
      const existing = JSON.parse(readFileSync(path, 'utf8')) as NightlyResult;
      if (existing.state === 'publishing') return publish(existing);
      if (existing.state === 'running') {
        const stopped: NightlyResult = { night: options.night, state: 'not-measured', reason: 'previous execution was interrupted; result not verified' };
        save(stopped);
        return stopped;
      }
      return existing;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const readiness = await options.readiness();
    if (!readiness.ready) {
      if (!options.finalAttempt) return null;
      const result: NightlyResult = { night: options.night, state: 'not-measured', reason: readiness.reason };
      save(result);
      return result;
    }
    const previous = options.previous();
    save({ night: options.night, state: 'running' });
    const rows = await runAllOnBoth(options.runner);
    if (!lock.stillHeld()) throw new Error('nightly lock lost; refusing to publish');
    if (rows.length === 0) {
      if (!options.finalAttempt) { unlinkSync(path); return null; }
      const result: NightlyResult = { night: options.night, state: 'not-measured', reason: 'No playbook recipes were available.' };
      save(result);
      return result;
    }
    const unavailable = rows.flatMap(row => [row.windows, row.mac]).find(cell => cell.state === 'not-measured' && !cell.run && cell.reason?.includes('no free test machine'));
    if (unavailable) {
      if (!options.finalAttempt) { unlinkSync(path); return null; }
      const result: NightlyResult = { night: options.night, state: 'not-measured', reason: unavailable.reason! };
      save(result);
      return result;
    }
    const pending: NightlyResult = { night: options.night, state: 'publishing', rows, previous, tableId: `table-${randomUUID()}` };
    save(pending);
    return publish(pending);
  } finally { lock.release(); }
}
