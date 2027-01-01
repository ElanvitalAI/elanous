// FLEET-CANDIDATES-TRUTH (12-22: 146 main-repair goals named 41 test files; test/cli/pr-cli.test.ts alone had 66 of them).
// The real inbox, the real close door and the real fact reader over temporary ledgers. Stand-ins: clock, the conductor's ledger file.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goalFactReader, liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { conductorDir, coversOf } from '../../../kit/failure-inbox/close-evidence.js';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

const now = Date.parse('2026-12-22T05:00:00Z'), FILE = 'test/cli/pr-cli.test.ts';
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'failure-merge-')); mkdirSync(conductorDir(root), { recursive: true }); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ref = (name: string, file = FILE) => `${file} > pr land > ${name}`;
const goalOf = (n: string) => `FU-MAIN-${n.repeat(20)}`;
const fail = (name: string, goal: string, file = FILE) => recordFailure(ref(name, file), { kind: 'test', ref: ref(name, file), goalId: goalOf(goal), evidence: `log of ${name}` }, root, now);
const row = (id: string) => failures(root).find(r => r.id === id)!;
const covered = (id: string) => coversOf(failures(root), id).map(r => r.id);
const goals = () => JSON.parse(readFileSync(join(conductorDir(root), 'ledger.json'), 'utf8')).goals;
const queue = (ids: Record<string, string>, extra: Record<string, unknown> = {}) => writeFileSync(join(conductorDir(root), 'ledger.json'), JSON.stringify({ batches: {}, pregates: {},
  goals: Object.fromEntries(Object.entries(ids).map(([g, id]) => [goalOf(g), { id: goalOf(g), status: 'verified', why: `failure-inbox ${id}`, ...extra }])) }));
const refused = (id: string, evidence: string) => expect(closeFailure(id, evidence, root, now)).rejects.toThrow();
const facts = () => goalFactReader({ ...liveGoalFactPorts(root), cellBodies: () => new Map(), customerNames: () => [] });

test('C1 · cases of one file become one repair: the kept goal names them all, the merged goal leaves the queue', async () => {
  const kept = fail('blocks an overlap', 'A'), other = fail('reads the base', 'B');
  queue({ A: kept, B: other });
  await closeFailure(other, `merged-into ${kept}`, root, now);
  expect(row(other)).toMatchObject({ status: 'closed', proof: `merged-into ${kept}` });
  expect(row(kept).status).toBe('new'); expect(covered(kept)).toEqual([other]);
  expect([goals()[goalOf('A')].status, goals()[goalOf('B')].status]).toEqual(['verified', 'done']);
  expect(facts().closed(goalOf('B'))).toContain(`merged-into ${kept}`);
  expect(facts().closed(goalOf('A'))).toBeNull();
});

test('C2 · the inbox sweep makes one goal and one cell for two cases of one file, and the launch carries both case names', async () => {
  const report = (name: string) => recordFailure(ref(name), { kind: 'test', ref: ref(name), evidence: `log of ${name}` }, root, now);
  const kept = report('blocks an overlap'), other = report('reads the base');
  const opened: string[] = [];
  await sweepFailures(root, now, { clock: () => now, brain: async () => 'P0 long STRUCTURAL', register: (_v, cell) => { opened.push(cell.id); } });
  expect(opened).toEqual([`FU-MAIN-${kept}`]); // one cell per cause: before, both cases got a cell and were merged by hand afterwards
  expect(goals()[`FU-MAIN-${other}`]).toBeUndefined();
  expect(row(other).proof).toBe(`merged-into ${kept}`);
  const sent: { id: string; goal: string }[] = [];
  const ports = { ...liveGoalFactPorts(root), customerNames: () => [], openRepairs: () => [], cellBodies: () => new Map(), boardSet: () => true, preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
    hosts: (purpose: string) => purpose === 'ta-launch' ? ['pad-1', 'pad-2'] : [], readBatch: () => null, prView: () => null, mail: () => false,
    launch: (_h: string, _b: string, batch: ReadonlyArray<{ id: string; goal: string }>) => { sent.push(...batch); return { ok: true, detail: 'sim' }; } } as unknown as ConductorPorts;
  nodePlace({ now: new Date(now), dir: conductorDir(root), runId: 'sim-merge', policy: loadFleetConductorPolicy(), ports } as ConductorDeps);
  expect(sent.map(g => g.id)).toEqual([`FU-MAIN-${kept}`]);
  expect(sent[0]!.goal).toContain('blocks an overlap'); expect(sent[0]!.goal).toContain('reads the base');
});

test('E1 · another file, a closed or unknown incident, itself, and a carrier are refused, and nothing changes', async () => {
  const kept = fail('one', 'A'), same = fail('two', 'B'), far = fail('one', 'C', 'src/other.test.ts'), third = fail('three', 'D');
  queue({ A: kept, B: same, C: far, D: third });
  await refused(far, `merged-into ${kept}`); await refused(kept, `merged-into ${kept}`); await refused(same, 'merged-into NOPE-1');
  await closeFailure(same, `merged-into ${kept}`, root, now);
  await refused(third, `merged-into ${same}`);
  await refused(kept, `merged-into ${third}`);   // it carries another case: its names would be lost
  expect(failures(root).filter(r => r.closed !== undefined).map(r => r.id)).toEqual([same]);
});

test('E2 · a merged case that fails again counts on the open repair · after that repair closed it opens a new incident', async () => {
  const kept = fail('one', 'A'), same = fail('two', 'B');
  queue({ A: kept, B: same });
  await closeFailure(same, `merged-into ${kept}`, root, now);
  expect(fail('two', 'B')).toBe(kept);
  expect(row(kept)).toMatchObject({ count: 2, evidence: 'log of one' }); expect(covered(kept)).toEqual([same]);
  const receipt = join(root, 'test-receipt.json');
  const main = require('node:child_process').execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
  writeFileSync(receipt, JSON.stringify({ file: 'test/cli/pr-cli.test.ts', main, host: 'sim-host', cases: { 'test/cli/pr-cli.test.ts > pr land > one': 'pass', 'test/cli/pr-cli.test.ts > pr land > two': 'pass' } }));
  await closeFailure(kept, 'test green ' + receipt, root, now, { git: gitAt(process.cwd()) });
  const again = fail('two', 'B');
  expect([kept, same]).not.toContain(again);
  expect(row(again).status).toBe('new');
});

test('E3 · a goal at work is not taken away', async () => {
  const kept = fail('one', 'A'), busy = fail('two', 'B');
  queue({ A: kept, B: busy }, { status: 'placed', host: 'aws3' });
  await refused(busy, `merged-into ${kept}`);
  expect(covered(kept)).toEqual([]);
});

test('E4 · a stop between the two writes loses and doubles nothing: the goal is not placed, the same close again retires it once', async () => {
  const kept = fail('one', 'A'), same = fail('two', 'B');
  queue({ A: kept, B: same });
  const ledger = join(conductorDir(root), 'ledger.json');
  const text = readFileSync(ledger, 'utf8');
  await closeFailure(same, `merged-into ${kept}`, root, now);
  writeFileSync(ledger, text); // the ledger write never reached the disk
  expect(goals()[goalOf('B')].status).toBe('verified');
  expect(facts().closed(goalOf('B'))).toContain(`merged-into ${kept}`);
  const revisions = () => readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').trim().split('\n').length, before = revisions();
  await refused(same, 'merged-into NOPE-1');
  await closeFailure(same, `merged-into ${kept}`, root, now);
  expect(goals()[goalOf('B')]).toMatchObject({ status: 'done', summary: `merged-into ${kept}` });
  expect(await closeFailure(same, `merged-into ${kept}`, root, now)).toMatchObject({ status: 'closed', proof: `merged-into ${kept}` }); // idempotent after the repair
  expect(revisions()).toBe(before);
  expect(covered(kept)).toEqual([same]);
});
