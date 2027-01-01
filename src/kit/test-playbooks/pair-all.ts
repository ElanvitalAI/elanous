import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { acquireLockAsync, withFileLockSync } from '../../storage/file-lock.js';
import { join } from 'node:path';
import { loadPlaybooks } from './store.js';
import type { PlaybookRunner } from './runner.js';
import type { RunRow } from './types.js';

type Cell = { state: string; reason?: string; run?: string };
export interface AllPlaybookRow { recipe: string; windows: Cell; mac: Cell; verdict: string; seconds: number | null; firstDifferentStep: string | null }
export interface TableComparison { previousTable: string | null; new: string[]; gone: string[]; still: string[]; verdictChanged: Array<{ recipe: string; before: string; after: string }> }
export interface PlaybookTable { schema: 'playbook-table@1'; id: string; completedAt: string; rows: AllPlaybookRow[]; comparison?: TableComparison }
const TABLE_ID = /^table-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tablesDir = (runner: PlaybookRunner) => join(runner.stateRoot, 'test-playbooks', 'tables');

function compareTables(previous: PlaybookTable | null, rows: AllPlaybookRow[]): TableComparison {
  const before = new Map((previous?.rows ?? []).map(row => [row.recipe, row.verdict]));
  const after = new Map(rows.map(row => [row.recipe, row.verdict]));
  // A measured wrong verdict is a difference; unmeasured is never a pass or a resolved difference.
  const wrongBefore = [...before].filter(([, verdict]) => verdict === 'wrong').map(([recipe]) => recipe);
  const wrongAfter = [...after].filter(([, verdict]) => verdict === 'wrong').map(([recipe]) => recipe);
  return { previousTable: previous?.id ?? null,
    new: wrongAfter.filter(recipe => !before.has(recipe) || before.get(recipe) === 'ok').sort(),
    gone: wrongBefore.filter(recipe => !after.has(recipe) || after.get(recipe) === 'ok').sort(),
    still: wrongAfter.filter(recipe => before.get(recipe) === 'wrong').sort(),
    verdictChanged: [...after].filter(([recipe, verdict]) => before.has(recipe) && before.get(recipe) !== verdict).map(([recipe, verdict]) => ({ recipe, before: before.get(recipe)!, after: verdict })).sort((a, b) => a.recipe.localeCompare(b.recipe)),
  };
}

/** Publish a whole immutable record under a short cross-process comparison lock. */
export function savePlaybookTable(runner: PlaybookRunner, rows: AllPlaybookRow[], id = `table-${randomUUID()}`): PlaybookTable {
  if (!TABLE_ID.test(id)) throw new Error(`invalid table id: ${id}`);
  const dir = tablesDir(runner); mkdirSync(dir, { recursive: true });
  return withFileLockSync(join(dir, '.publish.lock'), () => {
  try {
    const existing = showPlaybookTable(runner, id);
    if (JSON.stringify(existing.rows) !== JSON.stringify(rows)) throw new Error(`table contents differ: ${id}`);
    return existing;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const files = readdirSync(dir).filter(name => name.endsWith('.json') && TABLE_ID.test(name.slice(0, -5)));
  const tables = files.map(name => showPlaybookTable(runner, name.slice(0, -5)));
  // Previous records created before comparisons were introduced remain readable.
  // A comparison's predecessor relation orders records even when wall-clock timestamps tie.
  const parents = new Set(tables.flatMap(table => table.comparison?.previousTable ? [table.comparison.previousTable] : []));
  const heads = tables.filter(table => !parents.has(table.id)).sort((a, b) => a.completedAt.localeCompare(b.completedAt) || a.id.localeCompare(b.id));
  const previous = heads.at(-1) ?? null;
  const table: PlaybookTable = { schema: 'playbook-table@1', id, completedAt: new Date().toISOString(), rows, comparison: compareTables(previous, rows) };
  const target = join(dir, `${table.id}.json`); const temporary = join(dir, `.${table.id}.tmp`);
  let fd: number | undefined;
  try {
    try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    fd = openSync(temporary, 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify(table, null, 2)}\n`); fsyncSync(fd); closeSync(fd); fd = undefined;
    renameSync(temporary, target);
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temporary); } catch { /* no temporary file to remove */ }
    throw error;
  }
  return table;
  }, { breakDeadHolder: true });
}

export function showPlaybookTable(runner: PlaybookRunner, id: string): PlaybookTable {
  if (!TABLE_ID.test(id)) throw new Error(`invalid table id: ${id}`);
  const value: unknown = JSON.parse(readFileSync(join(tablesDir(runner), `${id}.json`), 'utf8'));
  if (!value || typeof value !== 'object' || (value as PlaybookTable).schema !== 'playbook-table@1' || (value as PlaybookTable).id !== id || typeof (value as PlaybookTable).completedAt !== 'string' || !Array.isArray((value as PlaybookTable).rows)) throw new Error(`invalid table record: ${id}`);
  const rows = (value as PlaybookTable).rows;
  if (rows.some(row => !row || typeof row.recipe !== 'string' || !row.recipe.trim() || !['ok', 'wrong', 'not-measured'].includes(row.verdict)) || new Set(rows.map(row => row.recipe)).size !== rows.length) throw new Error(`invalid table rows: ${id}`);
  return value as PlaybookTable;
}

/** Run checked recipes in sequence. Missing machines and failed reads are never passes. */
export async function runAllOnBoth(runner: PlaybookRunner): Promise<AllPlaybookRow[]> {
  const dir = join(runner.stateRoot, 'test-playbooks'); mkdirSync(dir, { recursive: true });
  // Do not wait behind an active suite: the caller can retry without accidentally running twice.
  const lock = await acquireLockAsync(join(dir, 'all-both.lock'), { breakDeadHolder: true, maxTries: 2 });
  try {
  const recipes = loadPlaybooks(runner.root);
  const rows: AllPlaybookRow[] = [];
  let stopped = false;
  for (const recipe of recipes) {
    const row: AllPlaybookRow = { recipe: recipe.id, windows: { state: 'not-measured', reason: 'not started' }, mac: { state: 'not-measured', reason: 'not started' }, verdict: 'not-measured', seconds: null, firstDifferentStep: null };
    for (const kind of ['windows', 'mac'] as const) {
      if (!recipe.machines.includes(kind)) { row[kind] = { state: 'not-applicable', reason: `recipe does not support ${kind}` }; continue; }
      if (stopped) { row[kind] = { state: 'not-measured', reason: 'stopped' }; continue; }
      if (!lock.stillHeld()) throw new Error('playbook suite lock lost; refusing to start another run');
      try {
        const run: RunRow = await runner.run(recipe.id, { kind });
        if (run.state === 'stopped') stopped = true;
        let reason: string | undefined;
        if (run.state !== 'ok' && run.state !== 'wrong') {
          const detail = runner.show(run.id);
          const event = detail.steps.find((step: { state?: string }) => step.state === 'not-measured') as { says?: string } | undefined;
          reason = event?.says?.trim() || detail.log.at(-1)?.trim() || `run ended ${run.state || 'unknown'}`;
        }
        row[kind] = { state: run.state === 'ok' || run.state === 'wrong' ? run.state : 'not-measured', run: run.id, ...(reason ? { reason } : {}) };
        if (Number.isFinite(run.seconds) && run.seconds >= 0) row.seconds = (row.seconds ?? 0) + run.seconds;
        row.firstDifferentStep ??= run.first_wrong?.step ?? null;
      } catch (error) { row[kind] = { state: 'not-measured', reason: (error instanceof Error ? error.message : String(error)).trim() || 'run failed without an error message' }; }
    }
    const states = [row.windows.state, row.mac.state].filter(s => s !== 'not-applicable');
    row.verdict = states.includes('wrong') ? 'wrong' : states.length > 0 && states.every(s => s === 'ok') ? 'ok' : 'not-measured';
    if (states.includes('not-measured')) row.seconds = null;
    rows.push(row);
  }
  if (!lock.stillHeld()) throw new Error('playbook suite lock lost; results not published');
  return rows;
  } finally { lock.release(); }
}
