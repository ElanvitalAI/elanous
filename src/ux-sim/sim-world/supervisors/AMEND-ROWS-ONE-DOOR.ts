import type { SpawnSyncReturns } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The shipped `checklist rows` command runs here on a board of its own: a rewrite of a cell's rows needs a checker of another company.
const VERSION = '0.0.1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AMEND-ROWS-ONE-DOOR',
  title: 'The rows of a cell change only after another company checked them, and the old rows come back exactly',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..'), root = join(ctx.universeRoot, 'board'), file = join(root, 'in.json');
    mkdirSync(join(root, 'release', VERSION), { recursive: true });
    writeFileSync(join(root, 'release', VERSION, 'checklist.json'), JSON.stringify({ version: VERSION, items: [], history: [] }));
    const cli = (...args: string[]) => spawnElanousSync(['--config-dir', root, 'release', 'checklist', ...args, '--version', VERSION], {
      stateDir: root, bin: join(repo, 'bin/elanous.mjs'), cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_TRACK: 'OP' } }) as SpawnSyncReturns<string>;
    const id = `ROWS-${ctx.seed}`, proof = { kind: 'sim', ref: `supervisors/GOAL-${id}-PROOF`, status: 'new' };
    const cell = (name: string, edge: string, event: string) => ({ id: name, title: name, priority: 'P1', done: `${name} opens`, contract: { contract: 'goal-contract@1',
      core: [{ id: 'C1', claim: `The door opens on ${event.toLowerCase()}`, security4: 'none', proof }], sim: { device: 'supervisors', status: 'exists' },
      edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }, { id: 'E2', case: `${event} comes twice`, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event, proof }] } });
    writeFileSync(file, [cell(id, 'An old edge', 'An old event'), cell('OTHER-A', 'A shared edge', 'Event of A'), cell('OTHER-B', 'A shared edge', 'Event of B')].map(c => JSON.stringify(c)).join('\n'));
    const added = cli('add-bulk', '--file', file);
    if (added.status !== 0) return simWorldFailure(`the board was not made: ${added.stderr.slice(-400)}`);
    const read = () => {
      const item = (JSON.parse(cli('list', '--json').stdout) as { items: { id: string; doneCriterion?: string; contract: unknown }[] }).items.find(i => i.id === id)!;
      return { done: item.doneCriterion, contract: JSON.stringify(item.contract), raw: item.contract as { edges: { case: string }[]; universe: { event: string }[]; core: unknown } };
    };
    const old = read();
    const ask = { expected: old.raw, edge: 'The door is opened while it is locked', event: 'A key opens the door', leaving: 'none', author: 'google', checker: 'openai', verdict: 'accept', why: 'stricter' };
    const rows = (change: object) => { writeFileSync(file, JSON.stringify({ ...ask, ...change })); return cli('rows', id, '--file', file); };
    const wrong: [string, object, string][] = [['one company', { checker: 'Google' }, 'same company'], ['refused by the checker', { verdict: 'refuse' }, 'the checker refused'],
      ['a shared row', { edge: 'A shared edge' }, 'is in 3 cells'], ['a contract that was not read', { expected: { ...old.raw, stop: ['another'] } }, 'changed after it was read'],
      ['nothing said about what leaves', { leaving: ' ' }, 'what leaves the cell']];
    for (const [name, change, words] of wrong) {
      const r = rows(change);
      if (r.status === 0 || !r.stderr.includes(words)) return simWorldFailure(`${name} was not refused: ${r.status} ${r.stderr.slice(-300)}`);
    }
    if (read().contract !== old.contract) return simWorldFailure('a refused rewrite changed the board');
    const ok = rows({}), now = read();
    if (ok.status !== 0 || now.raw.edges[0]?.case !== ask.edge || now.raw.universe[0]?.event !== ask.event) return simWorldFailure(`the new rows are not on the board: ${ok.stderr.slice(-400)}`);
    if (now.done !== old.done || JSON.stringify(now.raw.core) !== JSON.stringify(old.raw.core) || now.raw.edges[1]?.case !== old.raw.edges[1]?.case) return simWorldFailure('the rewrite moved more than the two rows');
    const undone = cli('rows', id, '--undo');
    if (undone.status !== 0 || read().contract !== old.contract) return simWorldFailure(`the old rows did not come back: ${undone.stderr.slice(-400)}`);
    if (cli('rows', id, '--undo').status === 0) return simWorldFailure('an undo was undone');
    ctx.recorder.event('rows.amended', { refused: wrong.length });
    return { ok: true };
  },
}];
