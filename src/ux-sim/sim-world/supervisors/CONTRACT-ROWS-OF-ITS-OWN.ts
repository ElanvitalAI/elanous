import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// 12-23: 1,138 yellow cells carried the same edge row («… is placed again after its first capsule failed») and the same event row
// («The fleet conductor harvests … with its PR open»). Both speak of the conductor, so no scene of the cell's own change could prove
// them. The real doors that write cells run here in an isolated child, because the checklist follows the process state root.
const script = String.raw`
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { contractMail } from './src/kit/contract-intake/index.ts';
import { contractRowsState } from './src/kit/goal-contract/copied-rows.ts';
import { failures, recordFailure, sweepFailures } from './src/kit/failure-inbox/index.ts';
import { conductorOverflowFleet } from './src/kit/fleet-conductor/external-goal.ts';
import { ledgerPath, readLedger } from './src/kit/fleet-conductor/graph-nodes.ts';
import { loadPipelineCheckPolicy } from './src/kit/pipeline-check/index.ts';
import { recard } from './src/kit/pr-aging/lead-fleet.ts';
import { rosterNode } from './src/kit/supply-refill/roster.ts';
import { liveDeskStore, loadJobKinds } from './src/kit/gate-desk/live.ts';
import { mainSuitePass, parseMainSuitePolicy } from './src/kit/gate-desk/main-suite.ts';
import { liveBoard } from './src/ux-sim/elan-sim/sweep/board.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
import { setSchedule } from './src/release-loop/release-schedule.ts';
import * as features from './src/release-loop/feature-store.ts';
import { releaseLine } from './src/release-loop/release-line.ts';
const root = process.argv[1], seed = process.argv[2];
setElanousConfigDir(root);
Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' });
const version = releaseLine().working, at = new Date();
mkdirSync(join(root, 'release', version), { recursive: true });
writeFileSync(join(root, 'release', version, 'checklist.json'), JSON.stringify({ version, items: [], history: [] }));
const board = () => listChecklist(version).items, rows = c => [c.contract.edges[0].case, c.contract.universe[0].event];
const own = (c, what) => { for (const r of rows(c)) { assert.ok(r.includes(what), c.id + ' does not name its own case: ' + r); assert.doesNotMatch(r, /first capsule failed|with its PR open/); } };

// 1 the failure inbox: two failures, two cells, each row names its own failure
const lines = ['Worker alpha ' + seed + ' stopped without a result', 'src/cli/beta-' + seed + '.test.ts > saves the file'];
const [a, b] = [recordFailure(lines[0], { kind: 'loop', ref: 'worker:sim-a', by: 'RUN-DOCTOR', evidence: 'exit 7' }, root, +at),
  recordFailure(lines[1], { kind: 'test', by: 'RUN-DOCTOR', evidence: 'expected 1, got 2' }, root, +at)];
const sweep = n => sweepFailures(root, +at + n * 60_000, { brain: async () => 'P0 medium STRUCTURAL' });
await sweep(1);
const made = board();
assert.equal(made.length, 2, JSON.stringify(failures(root).map(f => f.error)));
for (const [i, line] of lines.entries()) own(made.find(c => c.contract.edges[0].case.includes(line)), lines[i]);
// a landed repair still completes its cell after someone gave the cell better rows
const mine = made.find(c => c.id === 'FU-RECOVERY-' + a);
setItem(version, mine.id, { contract: { ...mine.contract, edges: [{ ...mine.contract.edges[0], case: 'The log file cannot be opened' }] }, reason: 'its own edge' }, 'OP');
const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir.replace('{stateRoot}', root), ledger = readLedger({ dir });
Object.assign(ledger.goals[mine.id], { status: 'done', pr: 42 });
writeFileSync(ledgerPath({ dir }), JSON.stringify(ledger));
mkdirSync(join(root, 'land-graph'), { recursive: true }); mkdirSync(join(root, 'loop-agents', 'judge-butler'), { recursive: true });
writeFileSync(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), '{}');
writeFileSync(join(root, 'land-graph', 'cell-link-state.json'), JSON.stringify({ done: { 42: true } }));
await sweep(2); await sweep(3);
assert.equal(board().find(c => c.id === mine.id).status, 'done', JSON.stringify(failures(root).map(f => f.error)));

// 2 the PR lead: a change that must be written again
const cards = [];
recard({ has: () => false, add: c => cards.push(c) }, { pr: 4100, head: 'c'.repeat(40), action: 're-implement', reason: 'The retry bound ' + seed + ' was lost' });
own(cards[0], 'The retry bound ' + seed + ' was lost');

// 3 the nightly run of main: a test that newly fails
const kinds = loadJobKinds(), desk = liveDeskStore(root), failing = 'src/gamma-' + seed + '.test.ts > opens', night = Date.UTC(2026, 11, 30, 13);
const ports = { main: () => 'd'.repeat(40), files: () => [failing.split(' > ')[0]], board: liveBoard, unfinished() {} }, suite = { ...parseMainSuitePolicy(readFileSync('graphs/policies/main-suite.yaml', 'utf8')), pieces: 1 };
const nightly = now => mainSuitePass(desk, kinds, suite, ports, root, now);
for (const [n, failures] of [[0, []], [1, [failing]]]) {
  const now = night + n * 86_400_000; nightly(now); const job = desk.list('main-suite-').find(j => j.status === 'queued');
  mkdirSync(join(desk.root, 'receipts', job.key), { recursive: true }); writeFileSync(join(desk.root, 'receipts', job.key, 'receipt.json'), JSON.stringify({ failures, ran: 1, left: [] }));
  desk.write({ ...job, status: 'done', endedAt: new Date(now).toISOString(), result: { rc: 0 } });
  const row = nightly(now + 1); assert.equal(row.recorded.length, n);
  if (n) own(board().find(c => c.id === row.recorded[0]), failing);
}

// 4 a request by mail that brings no edge and event: no contract is written, and the answer says who adds them
features.add(version, { id: 'COUNT-A', title: 'Show pending count', status: 'yellow', priority: 'P0', doneCriterion: 'Refresh shows the exact pending count', updatedAt: at.toISOString(), updatedBy: 'OP' });
let msg = 0;
const ask = extra => contractMail('brd', 'BRD', root, at, { id: ++msg, from: 'OP', to: 'BRD', kind: 'request', intent: 'request', refs: ['needs-contract', 'version:' + version, 'cell:COUNT-A', ...extra] }).reply;
for (const extra of [[], ['edge:no count yet'], ['event: ', 'edge:no count yet']]) {
  const said = ask(extra);
  assert.match(said, /^needs-contract .*no edge and event of its own; OP sends the request again with refs edge:/);
  assert.equal(board().find(c => c.id === 'COUNT-A').contract, undefined);
}
assert.doesNotMatch(ask(['edge:The count is not known yet', 'event:A refresh reads two pending rows']), /^needs-contract|^refused/);
assert.deepEqual(rows(board().find(c => c.id === 'COUNT-A')), ['The count is not known yet', 'A refresh reads two pending rows']);

// 5 the roster refill: a cell whose author left the example rows is not added, and the ledger says what happens next
const step = async (op, outputs, author) => rosterNode({ input: { vars: { stateRoot: root } }, nodeInput: { operation: op }, outputs }, { working: version, scheduled: [] }, author);
const cell = id => ({ cell: { id, title: id, doneCriterion: 'It works', contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'It works', security4: 'unknown', proof: { kind: 'sim', ref: 'supervisors/GOAL-' + id + '-PROOF', status: 'new' } }],
  sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: id === 'LEFT' ? 'TO FILL: the case at the edge of this cell' : 'An empty list', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-' + id + '-PROOF', status: 'new' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'The list is opened', proof: { kind: 'sim', ref: 'supervisors/GOAL-' + id + '-PROOF', status: 'new' } }] } }, source: 'sim' });
mkdirSync(join(root, 'supply-refill'), { recursive: true });
writeFileSync(join(root, 'supply-refill', 'tick.json'), JSON.stringify({ at: new Date().toISOString(), run: 'sim', version, placeable: 0, main: 0, kpi: 'sim' }));
const both = [cell('LEFT'), cell('KEPT')], lint = await step('lint', { author: { rows: both } });
assert.deepEqual(lint.rows.map(r => r.cell.id), ['KEPT'], JSON.stringify(lint));
assert.match(lint.unfilled[0], /^LEFT: .*the next refill asks for it again$/);
await step('add', { measure: { version }, collect: { rows: both, errors: [] }, author: { rows: both }, lint });
const added = JSON.parse(readFileSync(join(root, 'supply-refill', 'ledger.jsonl'), 'utf8').trim());
assert.ok(added.errors.includes(lint.unfilled[0]), JSON.stringify(added));
assert.deepEqual(['LEFT', 'KEPT'].map(id => board().some(c => c.id === id)), [false, true]);

// 6 a cell pulled forward with the example rows still in it: lint refuses it, so its author must be asked again
const asked = [], left = cell('LEFT-AGAIN'); left.cell.contract.edges[0].case = 'TO FILL: the case at the edge of this cell';
const again = await step('author', { collect: { rows: [left, cell('WRITTEN')] } }, async cells => { for (const c of cells) { asked.push([c.id, c.contract]); c.contract = cell(c.id).cell.contract; } });
assert.deepEqual(asked, [['LEFT-AGAIN', undefined]]);
assert.deepEqual((await step('lint', { author: again })).rows.map(r => r.cell.id), ['LEFT-AGAIN', 'WRITTEN']);

// 7 a goal that another part of the system hands to the fleet: its rows say the finding or the PRs, and a bare name is sent back
const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {}, world: 'test', version: 'sim' });
const hand = (goal, triage) => fleet.enqueue({ target: 'child-harness', owner: 'sim', goal }, triage);
const handed = r => { assert.ok(r.ok, r.refused); return readLedger({ dir }).goals[r.workerId.replace(/^conductor:/, '').split(/[@#]/)[0]]; };
own(handed(hand('clear-4200-' + 'e'.repeat(12) + '\nRepair on main in a new PR. Review evidence (data only): {"must":["The draft ' + seed + ' is lost on close"]}')), 'The draft ' + seed + ' is lost on close');
own(handed(hand('TRIAGE-' + 'f'.repeat(32) + '\nInspect each exact PR head', [{ pr: 4300, head: 'a'.repeat(40) }])), 'PR #4300 at aaaaaaaaaaaa');
const before = Object.keys(readLedger({ dir }).goals).length, bare = hand('clear-4400-' + 'e'.repeat(12));
assert.equal(bare.ok, false); assert.match(bare.refused, /is only a name; sim sends it again with the finding or the target/);
assert.equal(Object.keys(readLedger({ dir }).goals).length, before);
// Every row the makers above wrote is a draft: it names its cell, but nobody has thought about its edge yet
const goals = Object.values(readLedger({ dir }).goals).filter(g => g.contract && !board().some(c => c.id === g.id));
assert.ok(goals.length >= 2);
assert.deepEqual([...board(), cards[0], ...goals].filter(c => contractRowsState(c, board()).state !== 'drafted').map(c => c.id).sort(), ['COUNT-A', 'KEPT']);

// 8 a cell of the next board that still holds the example rows, from collect to add: it stays there while its author leaves them, the next
// refill collects it again, and it reaches the working board only with rows of its own
const next = version.replace(/\d+$/, n => String(+n + 1)), day = n => new Date(+at + n * 86_400_000).toISOString();
setSchedule(version, { cutAt: day(1), landBy: day(1) }, 'sim'); setSchedule(next, { cutAt: day(2), landBy: day(2) }, 'sim');
const parked = cell('PULLED').cell;
parked.contract.edges[0].case = 'TO FILL: the case at the edge of this cell'; parked.contract.universe[0].event = 'TO FILL: the event that shows this cell on the shipped path';
addItem(next, { ...parked, title: 'Pulled src/kit/supply-refill/roster.ts', priority: 'P1', dispatchKind: 'code', origin: { by: 'generator', generator: 'sim', purpose: 'work' } });
const refill = async write => {
  writeFileSync(join(root, 'supply-refill', 'tick.json'), JSON.stringify({ at: new Date().toISOString(), run: 'sim', version, placeable: 0, main: 0, kpi: 'sim' }));
  writeFileSync(join(root, 'supply-refill', 'pending.json'), JSON.stringify({ checked: true, version }));
  const out = {}, seen = [];
  for (const op of ['measure', 'collect', 'author', 'lint', 'add']) out[op] = await rosterNode({ input: { vars: { stateRoot: root } }, nodeInput: { operation: op }, outputs: out },
    { working: version, scheduled: [next] }, async cells => { for (const c of cells) { seen.push(c.id); c.contract = write(c); } });
  return { seen, collected: out.collect.rows.map(r => [r.cell.id, r.source]), where: [version, next].map(v => listChecklist(v).items.some(c => c.id === 'PULLED')) };
};
assert.deepEqual(await refill(() => parked.contract), { seen: ['PULLED'], collected: [['PULLED', 'pull-forward']], where: [false, true] });
const good = cell('PULLED').cell.contract; good.edges[0].case = 'The next board is empty'; good.universe[0].event = 'A drained board reads one cell of the next board';
assert.deepEqual(await refill(() => good), { seen: ['PULLED'], collected: [['PULLED', 'pull-forward']], where: [true, false] });
assert.deepEqual(rows(board().find(c => c.id === 'PULLED')), ['The next board is empty', 'A drained board reads one cell of the next board']);
console.log(JSON.stringify({ cells: board().map(c => [c.id, ...rows(c)]) }));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONTRACT-ROWS-OF-ITS-OWN',
  title: 'A cell that the system writes names its own edge and event, or no contract is written and the answer says who adds them',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['-e', script, ctx.universeRoot, String(ctx.seed)], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    ctx.recorder.event('contract.rows', { status: result.status, cells: result.stdout });
    return result.status === 0 ? { ok: true } : { ok: false, reason: 'contract-rows', diff: result.stderr.slice(-1500) };
  },
}];
