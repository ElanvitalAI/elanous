import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// 12-22: 385 open recovery cells said one line, and 322 of their records had already closed. The real sweep door and the
// real checklist run in an isolated child, because the checklist follows the process state root.
const script = String.raw`
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { closeFailure, failures, promoteRepeatFailures, recordFailure, sweepFailures, sweepPolicy } from './src/kit/failure-inbox/index.ts';
import { listChecklist, setItem } from './src/release-loop/checklist.ts';
import { releaseLine } from './src/release-loop/release-line.ts';
const root = process.argv[1];
setElanousConfigDir(root);
Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' });
const version = releaseLine().working, start = Date.parse('2026-12-22T01:00:00Z');
let now = start;
const helpers = { brain: async () => 'P0 medium STRUCTURAL' };
const sweep = async (more = {}) => { now += 60_000; return sweepFailures(root, now, { ...helpers, ...more }); };
const board = () => listChecklist(version).items, cell = id => board().find(i => i.id === 'FU-RECOVERY-' + id);
const fail = n => recordFailure('Worker ' + n + ' stopped without a result', { kind: 'loop', ref: 'worker:sim-' + n, by: 'RUN-DOCTOR', evidence: 'Error: worker ' + n + ' exited 7 on sim-host-' + n + ': cannot open its log file' }, root, now);
mkdirSync(join(root, 'release', version), { recursive: true });
writeFileSync(join(root, 'release', version, 'checklist.json'), JSON.stringify({ version, items: [], history: [] }));
const [free, worked, open, told, repeatedClosed, repeatedOpen] = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'].map(fail);
fail('epsilon'); fail('epsilon'); fail('zeta'); fail('zeta'); // repeated before sweep: one structural cell, not a duplicate recovery cell
await sweep();
promoteRepeatFailures(root, now);
const struct = id => board().find(i => i.id === 'FAIL-STRUCT-' + id);
assert.equal(JSON.parse(struct(repeatedClosed).body).record, 'eln fail show ' + repeatedClosed);
assert.equal(cell(repeatedClosed), undefined);
// the cell the sweep itself wrote names its record, even for a failure seen once
const text = cell(free).body;
assert.equal(text.split('\n')[0], 'Worker alpha stopped without a result');
for (const part of ['eln fail show ' + free, 'worker:sim-alpha', 'RUN-DOCTOR', '2026-12-22T01:00:00.000Z', 'x1', 'sim-host-alpha']) assert.ok(text.includes(part), part);
setItem(version, 'FU-RECOVERY-' + worked, { evidence: 'pr:77' }, 'HAND-01');
setItem(version, 'FU-RECOVERY-' + told, { evidence: '\n  BLOCKED: the log is not on this host \n\n' }, 'HAND-02');
const kept = cell(told).evidence;
assert.ok(kept.startsWith('\n  BLOCKED') && kept.endsWith(' \n\n'), JSON.stringify(kept)); // the board keeps what the hand wrote, blank lines too
const receiptDir = join(root, 'r'.repeat(200), 'r'.repeat(200));
mkdirSync(receiptDir, { recursive: true });
const receipts = {};
for (const [id, name] of [[free, 'alpha'], [worked, 'beta'], [told, 'delta'], [repeatedClosed, 'epsilon']]) {
  const path = join(receiptDir, name + '.json');
  writeFileSync(path, JSON.stringify({ graphId: 'worker:sim-' + name, status: 'done', dryRun: false, runId: 'sim-' + name, startedAt: new Date(start + 1000).toISOString(), finishedAt: new Date(now).toISOString() }));
  receipts[id] = 'test green ' + path;
  await closeFailure(id, receipts[id], root, now);
}
assert.deepEqual([free, worked].map(id => failures(root).find(r => r.id === id).proof), [receipts[free], receipts[worked]]);
// rows and cells share one bound, and a queue longer than the bound does not starve the cell
const max = sweepPolicy(root).maxRows;
for (let i = 0; i < max; i++) fail('extra-' + String.fromCharCode(97 + i));
// 12-29: one cell's write took the sweep's whole 30 s and stood before the rows, so for 19 hours no failure was looked at. Out of time after its
// first look, a sweep has done a failure and no cell.
let looks = 0;
const short = await sweep({ clock: () => ++looks, brain: async () => { looks = sweepPolicy(root).budgetSec * 1000; return 'P0 medium STRUCTURAL'; } });
assert.ok(short.processed >= 1, short.line);
assert.equal(board().filter(x => x.dispatchKind === 'umbrella').length, 0);
for (let i = 0; i < max; i++) fail('later-' + String.fromCharCode(97 + i));
for (let left = 3, i = 0; left && i < 9; i++) {
  const r = await sweep(), now3 = 3 - board().filter(x => x.dispatchKind === 'umbrella').length;
  if (!i) assert.equal(r.processed, max - Math.floor(max / 4));
  left = now3;
}
const gone = cell(free);
assert.deepEqual([gone.dispatchKind, gone.status], ['umbrella', 'yellow']);
for (const part of [receipts[free], 'eln fail show ' + free, 'not a completion judgement']) assert.ok(gone.evidence.includes(part), part.slice(0, 40));
assert.notEqual(cell(open).dispatchKind, 'umbrella');
assert.notEqual(struct(repeatedOpen).dispatchKind, 'umbrella');
assert.deepEqual([struct(repeatedClosed).dispatchKind, struct(repeatedClosed).status, cell(told).dispatchKind], ['umbrella', 'yellow', 'umbrella']);
assert.ok(cell(told).evidence.startsWith(kept + '\n[record-closed] '));
assert.deepEqual([cell(worked).dispatchKind === 'umbrella', cell(worked).evidence], [false, 'pr:77']);
console.log(JSON.stringify({ retired: board().filter(i => i.dispatchKind === 'umbrella').length, cells: board().length }));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECOVERY-CELL-CARRIES-ITS-RECORD',
  title: 'A recovery cell names its original record, and leaves the work list when that record closed with proof',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 45_000,
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    ctx.recorder.event('recovery.cell', { status: result.status, receipt: result.stdout });
    return result.status === 0 ? { ok: true } : { ok: false, reason: 'recovery-cell-record', diff: result.stderr };
  },
}];
