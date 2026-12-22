// FLEET-CANDIDATES-TRUTH (12-22: 81 waiting repairs, 22 of them «Body hand-tab: stalled», one per tab).
// The real inbox, sweep, conductor ledger, fact reader and placement over temporary state. Stand-ins: clock, brain, hosts, launch.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conductorDir, coversOf } from '../../../kit/failure-inbox/close-evidence.js';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

const now = Date.parse('2026-12-22T05:00:00Z');
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'failure-cause-')); mkdirSync(conductorDir(root), { recursive: true }); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ledger = () => join(conductorDir(root), 'ledger.json');
const goals = () => JSON.parse(readFileSync(ledger(), 'utf8')).goals;
const setGoal = (id: string, patch: Record<string, unknown>) => { const l = JSON.parse(readFileSync(ledger(), 'utf8')); Object.assign(l.goals[id], patch); writeFileSync(ledger(), JSON.stringify(l)); };
const row = (id: string) => failures(root).find(r => r.id === id)!;
const fail = (line: string, ref: string, kind: 'loop' | 'other' | 'host' = 'loop') => recordFailure(line, { kind, ref, evidence: `log of ${ref}` }, root, now);
const sweep = (at = now) => sweepFailures(root, at, { clock: () => at, brain: async () => 'P0 long STRUCTURAL', register: () => {} });
const waiting = () => Object.values(goals() as Record<string, { id: string; status: string }>).filter(g => g.status === 'verified').map(g => g.id).sort();
const goalOf = (id: string) => `FU-RECOVERY-${id}`;
/** one real place tick: what each launch was given */
const place = (): { id: string; goal: string }[] => {
  const sent: { id: string; goal: string }[] = [];
  const ports = { ...liveGoalFactPorts(root), customerNames: () => [], cellBodies: () => new Map(), boardSet: () => true, preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
    hosts: (purpose: string) => purpose === 'ta-launch' ? ['pad-1', 'pad-2'] : [], readBatch: () => null, prView: () => null, mail: () => false,
    launch: (_h: string, _b: string, batch: ReadonlyArray<{ id: string; goal: string }>) => { sent.push(...batch); return { ok: true, detail: 'sim' }; } } as unknown as ConductorPorts;
  nodePlace({ now: new Date(now), dir: conductorDir(root), runId: 'sim-cause', policy: loadFleetConductorPolicy(), ports } as ConductorDeps);
  return sent;
};

test('C1 · the same failure in three places becomes one goal in the same sweep, and its launch names all three', async () => {
  const kept = fail('Tab output stalled', 'pane-a'), b = fail('Tab output stalled', 'pane-b'), c = fail('Tab output stalled', 'pane-c');
  await sweep();
  expect(waiting()).toEqual([goalOf(kept)]);
  expect(coversOf(failures(root), kept).map(r => r.id).sort()).toEqual([b, c].sort());
  const sent = place();
  expect(sent.map(g => g.id)).toEqual([goalOf(kept)]);
  for (const ref of ['pane-a', 'pane-b', 'pane-c']) expect(sent[0]!.goal).toContain(ref);
});

test('C2 · commit ids and numbers are not the cause, the message is', async () => {
  const one = fail('Diff refused for cc6685611841085af09f: files 7/60', 'LAND-REPAIR-1', 'other');
  fail('Diff refused for 8c070c738d5c9a455fd5: files 9/60', 'LAND-REPAIR-2', 'other');
  const far = fail('Diff refused for 8c070c738d5c9a455fd5: not an ancestor', 'LAND-REPAIR-3', 'other');
  await sweep();
  expect(waiting()).toEqual([goalOf(one), goalOf(far)].sort());
});

test('C3 · a goal the conductor read from the board, whose record never got its goalId, is folded too', async () => {
  const kept = fail('Tab output stalled', 'pane-a');
  await sweep();
  // reported more often than the kept one, so only the missing goalId keeps it from being chosen
  let other = '';
  for (let i = 0; i < 3; i++) other = recordFailure('Tab output stalled', { kind: 'loop', ref: 'pane-b', evidence: '{"host":null,"cell":null,"state":"stalled"}' }, root, now);
  const l = JSON.parse(readFileSync(ledger(), 'utf8'));
  l.goals[goalOf(other)] = { ...l.goals[goalOf(kept)], id: goalOf(other), why: 'small cell — one capsule' };
  writeFileSync(ledger(), JSON.stringify(l));
  expect(row(other).goalId).toBeUndefined();
  await sweep(now + 1000);
  expect(goals()[goalOf(other)]).toMatchObject({ status: 'done', summary: `merged-into ${kept}` });
});

test('E1 · a goal at work takes no more cases: its worker already has the text, so the new one waits as its own goal', async () => {
  const busy = fail('Tab output stalled', 'pane-a');
  await sweep();
  setGoal(goalOf(busy), { status: 'placed', host: 'pad-1' });
  const b = fail('Tab output stalled', 'pane-b');
  await sweep(now + 1000);
  expect(row(b).closed).toBeUndefined();
  await expect(closeFailure(b, `merged-into ${busy}`, root, now)).rejects.toThrow();
  // the same for a goal the conductor read from the board: its record has no goalId, only the name says whose it is
  writeFileSync(join(root, 'failure-inbox.jsonl'), readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8') + JSON.stringify({ ...row(busy), goalId: undefined }) + '\n');
  expect(row(busy).goalId).toBeUndefined();
  await expect(closeFailure(b, `merged-into ${busy}`, root, now)).rejects.toThrow();
  // so one cause has at most two goals, one at work and one waiting: the third case joins the waiting one
  const third = fail('Tab output stalled', 'pane-c');
  await sweep(now + 2000);
  expect(waiting()).toHaveLength(1);
  expect([row(b).proof, row(third).proof].filter(Boolean)).toHaveLength(1);
});

test('E2 · two goals at work, host failures and different messages stay apart', async () => {
  const a = fail('Tab output stalled', 'pane-a'), x = fail('Another message', 'pane-a');
  await sweep();
  setGoal(goalOf(a), { status: 'placed', host: 'pad-1' });
  const h = [fail('Host transport failure', 'pad-1', 'host'), fail('Host transport failure', 'pad-2', 'host')];
  await sweep(now + 1000);
  for (const id of [a, x, ...h]) expect(row(id).closed).toBeUndefined();
});

test('E3 · the failure coming back counts on the open repair, and opens a new incident once that repair closed', async () => {
  const kept = fail('Tab output stalled', 'pane-a'), b = fail('Tab output stalled', 'pane-b');
  await sweep();
  expect(row(b).proof).toBe(`merged-into ${kept}`);
  expect(fail('Tab output stalled', 'pane-b')).toBe(kept);
  expect(row(kept).count).toBe(2);
  setGoal(goalOf(kept), { greenReceipt: 'test green sim receipt' });
  await sweep(now + 1000);
  expect(row(kept).status).toBe('closed');
  expect([kept, b]).not.toContain(fail('Tab output stalled', 'pane-b'));
});

test('E4 · the record that already carries cases stays the kept one when another is repeated more', async () => {
  const kept = fail('Tab output stalled', 'pane-a'), b = fail('Tab output stalled', 'pane-b');
  await sweep();
  let loud = '';
  for (let i = 0; i < 4; i++) loud = fail('Tab output stalled', 'pane-loud');
  await sweep(now + 1000);
  expect(coversOf(failures(root), kept).map(r => r.id).sort()).toEqual([b, loud].sort());
  expect(waiting()).toEqual([goalOf(kept)]);
});

test('E5 · a list that would not fit the goal text is not cut: the case that does not fit keeps its own goal', async () => {
  const wide = (n: number) => `pane-${n}-${'x'.repeat(2400)}-end${n}`;
  const ids = [1, 2, 3, 4].map(n => fail('Tab output stalled', wide(n)));
  await sweep();
  const closed = ids.filter(id => row(id).closed !== undefined), kept = ids.find(id => coversOf(failures(root), id).length)!;
  expect(closed).toHaveLength(2);
  expect(waiting()).toHaveLength(2);
  const text = place().find(g => g.id === goalOf(kept))!.goal;
  for (const id of closed) expect(text).toContain(row(id).ref!);
});
