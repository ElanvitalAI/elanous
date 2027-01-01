// ELAN-REPAIR-GOAL-CONTRACT-MISSING (0.4.13 P0) — 12-12 13:39 KST: 169 Elan land repair goals «goal-rejected (contract missing)», 0 placed.
// The overflow door wrote the Elan's unit as a contractless `verified` implement row; the conductor rewrote it from the implement
// template (still no contract) and its verify node refused it. Now: a land repair unit is its PR's ONE repair goal (the repair kind ·
// LAND-REPAIR-<pr> · the repair cell's contract) and any other Elan goal brings a planned-scene contract.
import { afterAll, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landRepairUnitGoal, landRepairUnitOf } from '../elan-organ/form-source.js';
import { repairCellContract } from '../../land-graph/repair-cell.js';
import { conductorOverflowFleet, elanGoalContract, NO_RED_NAMED, liveRepairRowFor, retireContractlessRepairRows, takeRepair, type Row } from './external-goal.js';
import { loadFleetConductorPolicy } from './graph-nodes.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { openGoals } from './goal-text-store.js';
import { verifyGoal, writeGoal } from './index.js';
import { contractDocumentBlock, contractFromDocument, parseGoalContract } from '../goal-contract/index.js';
import { applyGoalWrite, type GoalWrite } from './goal-queue.js';

const dir = conductorTestDir('conductor-overflow-repair-');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const now = new Date('2026-12-12T04:40:00Z');
const ledger = () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, Record<string, unknown> & { id: string; status: string }> };
const repair = {
  prefix: 'LAND-REPAIR-', kind: 'land-repair',
  contract: (id: string, pr: number, cls: string) => repairCellContract(id, pr, cls, cls === 'review-must-fix' ? `a new head of #${pr} clears the blocking review` : null),
  done: (pr: number, cls: string) => `#${pr} is no longer refused for ${cls}`,
};

test.each(['routed', 'written', 'verified'])('an unplaced %s repair takes over a new head without another row', async status => {
  const root = conductorTestDir('repair-retarget-');
  try {
    const path = join(root, 'ledger.json');
    const id = 'LAND-REPAIR-42';
    writeFileSync(path, JSON.stringify({ goals: { [id]: { id, status, repairHead: 'aaaaaaaaaaaa', at: '2026-12-01T00:00:00.000Z',
      title: 'PR #42 @ aaaaaaaaaaaa — refused land-repair: old', goal: 'old compiled goal', attempts: 1, joiners: ['first'] } } }));
    const fleet = conductorOverflowFleet({ dir: root, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now, repair });
    const answer = await fleet.spawn({ target: 'child-harness', owner: 'second', goal: 'PR #42 @ bbbbbbbbbbbb — refused land-repair: new' });
    expect(answer).toMatchObject({ ok: true, workerId: `${'conductor:' + id}#second` });
    const goals = JSON.parse(readFileSync(path, 'utf8')).goals;
    expect(Object.keys(goals)).toEqual([id]);
    expect(goals[id]).toMatchObject({ status: 'routed', repairHead: 'bbbbbbbbbbbb', at: now.toISOString(),
      title: 'PR #42 @ bbbbbbbbbbbb — refused land-repair: new', attempts: 1, joiners: ['first', 'second'] });
    expect(goals[id].goal).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a PR contract refresh is idempotent and does not take another live owner', () => {
  const id = 'LAND-REPAIR-42', head = 'a'.repeat(40);
  const old = elanGoalContract(id, 'Old promise', { edge: 'old edge', event: 'old event' });
  const fresh = elanGoalContract(id, 'New promise', { edge: 'new edge', event: 'new event' });
  const row = { id, status: 'verified', kind: 'land-repair', goal: contractDocumentBlock(old), contract: old, repairHead: head, attempts: 2, host: 'worker' } as Row;
  const write = { op: 'launch', at: now.toISOString(), id, pr: 42, head, retry: false, keepHosts: false,
    row: { ...row, goal: contractDocumentBlock(fresh), contract: fresh } } satisfies GoalWrite;
  const goals = { [id]: row };
  applyGoalWrite(goals, write);
  const once = JSON.stringify(goals);
  applyGoalWrite(goals, write);
  expect(JSON.stringify(goals)).toBe(once);
  expect(goals[id]).toMatchObject({ status: 'verified', attempts: 2, host: 'worker', contract: { core: [{ claim: 'New promise' }] } });
  const embedded = contractFromDocument(goals[id]!.goal!);
  expect('value' in embedded && embedded.value.core[0]?.claim).toBe('New promise');

  const owner = 'ELAN-ONE-PR-42-AAAAAAAAAAAA-REFUSED';
  const other = { [owner]: { ...row, id: owner, status: 'placed', contract: old } };
  const before = JSON.stringify(other);
  expect(() => applyGoalWrite(other, { ...write, head: undefined })).toThrow('Active repair ' + owner);
  expect(JSON.stringify(other)).toBe(before);
});

test('the unit line round-trips: PR ⊕ head prefix ⊕ class', () => {
  const line = landRepairUnitGoal(45578, 'bf8a81db9cd4c89a2cff3ed2f794e6e891d68a65', 'review-must-fix', 'review fail by terra on this head');
  expect(line).toBe('PR #45578 @ bf8a81db9cd4 — refused review-must-fix: review fail by terra on this head');
  expect(landRepairUnitOf(`${line}\nrepo: /r`)).toEqual({ pr: 45578, head: 'bf8a81db9cd4', cls: 'review-must-fix' });
  expect(landRepairUnitOf('booth-glb-place')).toBeNull();
});

test('a repair unit becomes LAND-REPAIR-<pr> routed with a complete contract · a second Elan on the same PR joins it', async () => {
  const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now, runId: 'elan-a', repair });
  const goal = 'PR #45578 @ bf8a81db9cd4 — refused review-must-fix: review fail by terra on this head\nrepo: /r\ndone when: probe:pr-ready';
  const a = await fleet.spawn({ target: 'child-harness', goal, owner: 'elan-land-repair-task-1', params: { elan: 'elan-land-repair-task-1' } } as never);
  expect(a).toMatchObject({ ok: true, workerId: 'conductor:LAND-REPAIR-45578' });
  const row = ledger().goals['LAND-REPAIR-45578']!;
  expect(row).toMatchObject({ status: 'routed', kind: 'land-repair', priority: 'P0', done: '#45578 is no longer refused for review-must-fix' });
  expect(row.goal).toBeUndefined();
  const c = parseGoalContract(row.contract);
  expect('value' in c && !c.incomplete).toBe(true);
  expect('value' in c ? c.value.core[0]!.claim : '').toBe('a new head of #45578 clears the blocking review · proved by running the repaired behaviour, never by a commit or a merge of the branch');
  // the second organ run's Elan on the same PR: no second row
  const other = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now, runId: 'elan-b', repair });
  const b = await other.spawn({ target: 'child-harness', goal: goal.replace('elan', 'x'), owner: 'elan-land-repair-task-2', params: { elan: 'elan-land-repair-task-2' } } as never);
  expect(b).toMatchObject({ ok: true, workerId: 'conductor:LAND-REPAIR-45578#elan-land-repair-task-2' });
  expect(Object.keys(ledger().goals).filter(k => k.includes('45578'))).toEqual(['LAND-REPAIR-45578']);
  // the joined Elan stopping leaves the owner's goal alone · the owner stopping cancels it before placement (routed)
  expect(await other.stop((b as { workerId: string }).workerId, 'idle')).toMatchObject({ ok: true, detail: 'left LAND-REPAIR-45578 to its owner (joined)' });
  expect(ledger().goals['LAND-REPAIR-45578']!.status).toBe('routed');
  // the owner stopping while a joiner still waits leaves the goal · once nobody waits, the owner cancels it before placement
  const third = await other.spawn({ target: 'child-harness', goal, owner: 'elan-land-repair-task-3', params: { elan: 'elan-land-repair-task-3' } } as never);
  expect(await fleet.stop((a as { workerId: string }).workerId, 'idle')).toMatchObject({ ok: true, detail: 'left LAND-REPAIR-45578 to its joiners (elan-land-repair-task-3)' });
  expect(ledger().goals['LAND-REPAIR-45578']!.status).toBe('routed');
  // the last joiner leaving after the owner = everybody gone → the unplaced goal is cancelled (no second owner stop needed)
  expect(await other.stop((third as { workerId: string }).workerId, 'idle')).toMatchObject({ ok: true, detail: 'stopped' });
  expect(ledger().goals['LAND-REPAIR-45578']!.status).toBe('failed');
});

test('the written repair goal passes the conductor verify node (the 12-12 refusal is gone)', () => {
  const p = loadFleetConductorPolicy();
  const row = openGoals(dir, ledger().goals as never)['LAND-REPAIR-45578']!;   // it was stopped above: its contract is beside the ledger
  const text = writeGoal({ id: row.id, version: 'elan', priority: 'P0', title: String(row.title), done: String(row.done), kind: 'land-repair', world: 'ops', contract: row.contract as never }, 'fix the must-fix finding', p);
  expect(verifyGoal(row.id, text, p)).toEqual([]);
});

test('a live legacy Elan row is joined only with a contract · a contractless unplaced one is retired · settled ones are ignored', () => {
  const C = 'ELAN-ELAN-LAND-REPAIR-TASK-9-PR-45282-0F92CE7E91BB-REFUSED-PREGA';
  const N = 'ELAN-ELAN-LAND-REPAIR-TASK-7-PR-45237-6B304C18E198-REFUSED-PREGA';
  const goals: Record<string, { id: string; status: string; contract?: unknown; why?: string }> = {
    [C]: { id: C, status: 'placed', contract: elanGoalContract(C, 'done', { edge: 'an empty list', event: 'the list is opened' }) },
    [N]: { id: N, status: 'routed' },
    'ELAN-ELAN-LAND-REPAIR-TASK-8-PR-45280-15FC1EC78AB0-REFUSED-PREGA': { id: 'ELAN-ELAN-LAND-REPAIR-TASK-8-PR-45280-15FC1EC78AB0-REFUSED-PREGA', status: 'carded' } };
  expect(liveRepairRowFor(goals, 45282, 'LAND-REPAIR-')?.id).toBe(C);
  expect(liveRepairRowFor(goals, 45237, 'LAND-REPAIR-')).toBeUndefined();
  expect(retireContractlessRepairRows(goals, 45237, 'LAND-REPAIR-45237')).toEqual([N]);
  expect(goals[N]).toMatchObject({ status: 'failed', why: 'superseded by LAND-REPAIR-45237 — written without a goal contract (ELAN-REPAIR-GOAL-CONTRACT-MISSING)' });
  expect(liveRepairRowFor(goals, 45280, 'LAND-REPAIR-')).toBeUndefined();
});

test('a non-repair Elan goal rides with the planned-scene contract (complete — never rewritten contractless)', async () => {
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {} }));
  const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now, runId: 'elan-c', repair });
  await fleet.spawn({ target: 'child-harness', goal: 'say-lines\nadd say lines', owner: 'elan-organ', params: { elan: 'elan-organ' } } as never);
  const row = ledger().goals['ELAN-ELAN-ORGAN-SAY-LINES']!;
  expect(row.status).toBe('verified');
  const embedded = contractFromDocument(String(row.goal));
  expect('value' in embedded && !embedded.incomplete && !embedded.legacy).toBe(true);
  expect(row.contract).toEqual(elanGoalContract(row.id, 'the PR is open, its pregate is green and the train can take it',
    { noEdge: NO_RED_NAMED, event: `The shipped path is used after the change: add say lines` }));
});

test('a new attempt at the same pull request goes on from the ways its bodies were given', () => {
  const row = (more: object) => ({ id: 'LAND-REPAIR-42', status: 'done', attempts: 1, at: now.toISOString(), title: '', why: '', kind: 'land-repair', ...more }) as unknown as Row;
  const sameCause = { cause: 'c', given: [{ way: 'cause-first' as const, head: 'a', batch: 'b' }] }, goals = { 'LAND-REPAIR-42': row({ repairHead: 'a'.repeat(12), sameCause }) };
  expect(takeRepair(goals, { op: 'repair', at: now.toISOString(), id: 'LAND-REPAIR-42', by: 'desk', pr: 42, head: 'b'.repeat(40), prefix: 'LAND-REPAIR-', row: row({ status: 'routed', repairHead: 'b'.repeat(12) }) }).at).toBe('written');
  expect(goals['LAND-REPAIR-42']!.sameCause).toEqual(sameCause);
});
