import type { SpawnSyncReturns } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// 12-23: one edge row and one event row reached 1,138 cells, and 80% of that day's new cells came in with a copied row. The shipped `add-bulk` command runs
// here on a board of its own.
const VERSION = '0.0.1';
interface Copied { field: string; text: string; cells: string[] }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BULK-CONTRACT-COPIED-ROW-NOTICE',
  title: 'A hand cannot register a contract row that three or more cells share, in a batch or one cell at a time',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const board = (name: string) => {
      const root = join(ctx.universeRoot, name), at = join(root, 'release', VERSION);
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'checklist.json'), JSON.stringify({ version: VERSION, items: [], history: [] }));
      return root;
    };
    const cli = (root: string, args: string[]) => spawnElanousSync(['--config-dir', root, 'release', 'checklist', ...args], {
      stateDir: root, bin: join(repo, 'bin/elanous.mjs'), cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_TRACK: 'OP' } }) as SpawnSyncReturns<string>;
    // Read back through the shipped door, not from the store's files.
    const count = (root: string) => {
      const r = cli(root, ['list', '--version', VERSION, '--json']);
      try { return (JSON.parse(r.stdout) as { items: unknown[] }).items.length; } catch { return `unreadable: ${r.stderr.slice(-300)}`; }
    };
    const cell = (id: string, edge: string, event: string, claim = `${id} opens`) => {
      const proof = { kind: 'sim', ref: `supervisors/GOAL-${id}-PROOF`, status: 'new' };
      return { id, title: id, priority: 'P1', done: claim, contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim, security4: 'none', proof }],
        sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event, proof }], stop: ['No shadow mode'] } };
    };
    const add = (root: string, cells: unknown[], flags: string[]) => {
      const file = join(root, 'batch.jsonl');
      writeFileSync(file, cells.map(c => JSON.stringify(c)).join('\n') + '\n');
      return cli(root, ['add-bulk', '--version', VERSION, '--file', file, ...flags]);
    };
    // Letters, so that the claims stay different when the id is read as «this cell».
    const ids = Array.from({ length: 20 }, (_, i) => `BATCH-${ctx.seed}-${String.fromCharCode(65 + i)}`);
    // The first three share an edge that only their own id tells apart. The last three share an event.
    const cells = ids.map((id, i) => cell(id, i < 3 ? `${id} is placed again after its first capsule failed` : `Case ${i} of the list`, i > 16 ? 'The list is opened' : `Event ${i} of the list`, `Row ${i} opens`));
    const b = board('batch');
    for (const flags of [['--dry-run'], []]) {
      const r = add(b, cells, ['--json', ...flags]);
      let said: { ok?: boolean; added?: unknown[]; copied?: Copied[] } = {};
      try { said = JSON.parse(r.stdout) as typeof said; } catch { /* reported below */ }
      const want: Copied[] = [{ field: 'edge', text: '<cell> is placed again after its first capsule failed', cells: ids.slice(0, 3) },
        { field: 'event', text: 'The list is opened', cells: ids.slice(17) }];
      if (said.ok || said.added?.length || JSON.stringify(said.copied) !== JSON.stringify(want))
        return simWorldFailure(`${flags[0] ?? 'write'}: ${JSON.stringify(said.copied)} · ${r.stderr.slice(-400)}`);
      const left = count(b);
      if (left !== 0) return simWorldFailure(`${flags[0] ?? 'write'} left ${left} cells on the board`);
    }
    const text = add(board('text'), cells, []).stderr;
    if (!text.includes('The same edge is in 3 cells') || !text.includes(ids.slice(0, 3).join(', '))) return simWorldFailure(`the refusal does not name the row: ${text.slice(-500)}`);
    // Two cells with one row, and the standard stop line in every cell: nothing to say.
    const own = board('quiet');
    const quiet = add(own, ids.map((id, i) => cell(id, i < 2 ? 'The list is empty' : `Case ${i} of the list`, `Event ${i} of the list`, `Row ${i} opens`)), ['--json']);
    let none: { ok?: boolean; copied?: Copied[] } = {};
    try { none = JSON.parse(quiet.stdout) as typeof none; } catch { /* reported below */ }
    if (!none.ok || none.copied?.length !== 0) return simWorldFailure(`a notice with nothing copied: ${quiet.stdout.slice(-400)} ${quiet.stderr.slice(-400)}`);
    // One cell at a time: the row is on the board twice, so the next cell that brings it is refused, and is added once its row is its own.
    const file = join(own, 'one.json'), next = `BATCH-${ctx.seed}-NEXT`;
    const one = (edge: string) => {
      writeFileSync(file, JSON.stringify(cell(next, edge, 'The next list is opened', 'The next row opens').contract));
      return cli(own, ['add', next, next, '--version', VERSION, '--priority', 'P1', '--contract', file]);
    };
    const refused = one('The list is empty');
    if (refused.status === 0 || !refused.stderr.includes('The same edge is in 3 cells') || count(own) !== 20) return simWorldFailure(`a third copy got in: ${refused.status} ${refused.stderr.slice(-400)}`);
    const fixed = one('The next list has one row');
    if (fixed.status !== 0 || count(own) !== 21) return simWorldFailure(`a cell with its own row was refused: ${fixed.stderr.slice(-400)}`);
    ctx.recorder.event('bulk.copied', { cells: ids.length, notices: 2 });
    return { ok: true };
  },
}];
