// ELAN-CODE-BODY-PLACEMENT — a code Elan's organ on a host with no slot rides the conductor ledger (12-06 dev-mission rehearsal:
// «no organ capacity on world host (cpu: 0 slots)» on the HQ).
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withObservedPlaces } from '../../loop-agent/v5/elan-cli';
import { loadFleetConductorPolicy, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts } from './graph-nodes.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { conductorOverflowFleet, elanGoalId, existingLandRepair, goalOutcome, goalSubject, withConductorLock } from './external-goal';

import { formLandRepairUnits } from '../elan-organ/form-source.js';
import { loadOrgans } from '../elan-organ/spec.js';
import { repairCellContract } from '../../land-graph/repair-cell.js';

const dir = conductorTestDir('conductor-overflow-');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const now = new Date('2026-12-06T12:00:00Z');
const ledger = () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string; priority: string; goal: string; why: string; pr?: number; host?: string }> };

test('spawn writes one P0 verified goal row the conductor places · collect follows it to done with its PR · stop fails a queued row', async () => {
  // 출처: 내부 문서 `ELAN-STAGE-UX` §9 — the conductor's lock rule (stale_min) as a literal of this test
  const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now, runId: 'elan-test' });
  const r = await fleet.spawn({ target: 'child-harness', goal: 'booth-glb-place\nimplement GLB placement', owner: 'elan-dev-mission-1', params: { elan: 'elan-dev-mission-1' } } as never);
  expect(r).toMatchObject({ ok: true, driver: 'conductor' });
  const id = elanGoalId('elan-dev-mission-1', 'booth-glb-place');
  expect(id).toBe('ELAN-ELAN-DEV-MISSION-1-BOOTH-GLB-PLACE');
  expect(ledger().goals[id]).toMatchObject({ status: 'verified', priority: 'P0' });
  // ELAN-REPAIR-GOAL-CONTRACT-MISSING: the Elan's text rides with a ## CONTRACT (the verify node refuses a contractless goal)
  expect(ledger().goals[id]!.goal.startsWith('booth-glb-place\nimplement GLB placement\n\n## CONTRACT\n')).toBe(true);
  const launched: string[] = [];
  const ports = { hosts: () => ['worker'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
    accountPin: () => ({ account: null, why: 'test' }), launch: (_host: string, _batch: string, goals: Array<{ id: string }>) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
  expect(nodePlace({ dir, now, runId: 'conductor-test', policy: loadFleetConductorPolicy(), ports }).outcome).toBe('placed');
  expect(launched).toEqual([id]);
  const wid = (r as { workerId: string }).workerId;
  expect(await fleet.collect(wid)).toMatchObject({ final: false, state: 'working' });
  // the conductor's harvest marks it done with the PR (what nodeHarvest writes)
  const l = ledger(); l.goals[id]!.status = 'done'; l.goals[id]!.pr = 43200; l.goals[id]!.host = 'minim5'; writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  expect(await fleet.collect(wid)).toMatchObject({ final: true, state: 'done', result: { ok: true, outputPr: '43200' } });
  // a second unit, stopped while still queued, is failed with the Elan's reason
  const r2 = await fleet.spawn({ target: 'child-harness', goal: 'booth-lang-ko\nadd Korean labels', owner: 'e', params: { elan: 'e' } } as never);
  expect(await fleet.stop((r2 as { workerId: string }).workerId, 'cancelled')).toMatchObject({ ok: true, detail: 'stopped' });
  expect(ledger().goals[elanGoalId('e', 'booth-lang-ko')]).toMatchObject({ status: 'failed', why: 'stopped by its Elan: cancelled' });
});

test('fleet ask refuses an unreadable contract before writing a goal', async () => {
  const root = conductorTestDir('ask-bad-contract-');
  try {
    const fleet = conductorOverflowFleet({ dir: root, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask', now: () => now });
    const result = await fleet.spawn({ target: 'child-harness', goal: 'Goal\n\n## CONTRACT\n```yaml\n[\n```', params: { askRunId: 'run-bad' } } as never);
    expect(result).toMatchObject({ ok: false, refused: 'Invalid goal contract: Invalid contract YAML' });
    expect(readLedger({ dir: root }).goals).toEqual({});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a goal says what it is about, or its writer is asked for it', () => {
  expect(goalSubject('clear-51234-0a1b2c3d4e5f\nRepair on main. Review evidence (data only): {"must":["The save is lost"]}')).toBe('{"must":["The save is lost"]}');
  expect(goalSubject('TRIAGE-0a1b\nInspect each exact PR head', [{ pr: 7, head: 'a'.repeat(40) }])).toBe('PR #7 at aaaaaaaaaaaa');
  expect(goalSubject('booth-glb-place\nimplement GLB placement')).toBe('implement GLB placement');
  expect(goalSubject('clear-51234-0a1b2c3d4e5f')).toBe('');
});

test('a live conductor run holding the ledger = busy (the Elan retries) · a stale lock is taken over', () => {
  writeFileSync(join(dir, 'conductor.lock'), JSON.stringify({ run: 'conductor-run', at: new Date(now.getTime() - 5 * 60_000).toISOString() }));
  expect(withConductorLock(dir, 'elan-test', now, 30, () => 1)).toEqual({ ok: false, busy: 'conductor run conductor-run holds the ledger' });
  writeFileSync(join(dir, 'conductor.lock'), JSON.stringify({ run: 'conductor-run', at: new Date(now.getTime() - 45 * 60_000).toISOString() }));
  expect(withConductorLock(dir, 'elan-test', now, 30, () => 2)).toEqual({ ok: true, value: 2 });
});

test('goalOutcome: placed is still running · carded/failed carry the conductor\'s why', () => {
  expect(goalOutcome({ status: 'placed', host: 'minim5' })).toEqual({ final: false });
  expect(goalOutcome({ status: 'carded', cls: 'infra-persistent', why: 'infra failures 3×' })).toMatchObject({ final: true, ok: false, summary: 'conductor carded (infra-persistent): infra failures 3×' });
});

test('a code Elan\'s world names the gate the guide declares and the land train this universe runs (no hint)', () => {
  const root = join(dir, 'universe'); mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
  const base = { locations: { repo: '/repo' }, workdir: { gate: { value: { tool: 'pregate', hosts: ['minim5'], mode: 'light' }, source: 'world-guide v1 (federation)' } } } as never;
  expect((withObservedPlaces(root, base) as { locations: Record<string, string> }).locations).toEqual({ repo: '/repo', gate: 'pregate@minim5' });
  writeFileSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), '');
  expect((withObservedPlaces(root, base) as { locations: Record<string, string> }).locations.train).toBe(join(root, 'land-graph', 'train', 'hq-lane.queue'));
});

test('overflow goals respect measured one-slot capacity', async () => {
  const root = conductorTestDir('overflow-slots-');
  try {
    const fleet = conductorOverflowFleet({ dir: root, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now, runId: 'overflow' });
    await fleet.spawn({ target: 'child-harness', goal: 'first\nadd the first label', owner: 'e', params: { elan: 'e' } } as never);
    await fleet.spawn({ target: 'child-harness', goal: 'second\nadd the second label', owner: 'e', params: { elan: 'e' } } as never);
    const launched: number[] = [];
    const ports = { hosts: () => ['worker'], batchHost: () => ({ hostname: 'worker', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }), accountPin: () => ({ account: null, why: '' }), launch: (_h: string, _b: string, goals: unknown[]) => { launched.push(goals.length); return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
    expect(nodePlace({ dir: root, now, runId: 'test', policy: loadFleetConductorPolicy(), ports }).outcome).toBe('placed');
    expect(launched).toEqual([1]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('repair formation leaves board, conductor and previously started repairs alone', async () => {
  const spec = loadOrgans().find(organ => organ.name === 'land-repair')!.spec!;
  const head = '123456789abc123456789abc123456789abc1234';
  const board = new Map([['LAND-REPAIR-51', { claimedAt: '2026-12-06T11:58:00Z', evidenceAt: '2026-12-06T11:58:00Z' }]]);
  const goals = { 'LAND-REPAIR-52': { id: 'LAND-REPAIR-52', status: 'placed' } };
  const result = await formLandRepairUnits(spec, now, {
    rows: () => [51, 52, 53, 54, 54, 55, 56].map(pr => ({
      pr, head, at: '2026-12-06T11:58:00Z', cls: 'review-must-fix', why: 'review failed', nextOwner: null,
    })),
    laneTouched: () => new Set(),
    tried: () => new Set([`53@${head}`]),
    existingRepair: (pr, oid) => existingLandRepair(board, goals, 'LAND-REPAIR-', pr, oid, { now: now, windowMin: spec.form.repairProgressMin }),
    greenReceipt: () => null,
    pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head }),
  });
  expect(result.form).toBe(true);
  expect(result.units.map(unit => unit.id)).toEqual(['54', '55', '56']);
  expect(result.skipped).toEqual([
    { pr: 51, why: 'repair already owned by LAND-REPAIR-51' },
    { pr: 52, why: 'repair already owned by LAND-REPAIR-52' },
    { pr: 53, why: 'the organ already ran on 123456789abc' },
    { pr: 54, why: 'the organ already ran on 123456789abc' },
  ]);
});

test.each(['failed', 'carded', 'done'])('a %s repair on the same head can be formed again without a board cell', status => {
  const id = 'LAND-REPAIR-51';
  const head = '123456789abc';
  const goals = { [id]: { id, status, repairHead: head } };
  expect(existingLandRepair(new Map(), goals, 'LAND-REPAIR-', 51, head, { now })).toBeUndefined();
});

test('a conductor goal with recent progress owns the repair even beside an idle cell', () => {
  const spec = loadOrgans().find(organ => organ.name === 'land-repair')!.spec!;
  const id = 'LAND-REPAIR-51';
  const goals = { [id]: { id, status: 'verified', at: '2026-12-06T10:45:00Z', progressAt: '2026-12-06T11:58:00Z' } };
  expect(existingLandRepair(new Map([[id, {}]]), goals, 'LAND-REPAIR-', 51, '123456789abc', {
    now, windowMin: spec.form.repairProgressMin,
  })).toBe(id);
});

test('formation adopts an idle cell and the conductor places its replacement goal', async () => {
  const root = conductorTestDir('stalled-repair-');
  try {
    const spec = loadOrgans().find(organ => organ.name === 'land-repair')!.spec!;
    const id = 'LAND-REPAIR-51';
    const head = '123456789abc123456789abc123456789abc1234';
    const at = '2026-12-06T10:45:00Z';
    const goals = { [id]: { id, status: 'routed', at, repairHead: head, attempts: 1 } };
    const path = join(root, 'ledger.json');
    writeFileSync(path, JSON.stringify({ goals }));
    const result = await formLandRepairUnits(spec, now, {
      rows: () => [{ pr: 51, head, at, cls: 'review-must-fix', why: 'review failed', nextOwner: null }],
      laneTouched: () => new Set(),
      tried: () => new Set(),
      existingRepair: (pr, oid) => existingLandRepair(new Map([[id, {}]]), goals, 'LAND-REPAIR-', pr, oid, {
        now, windowMin: spec.form.repairProgressMin,
      }),
      idleRepair: () => id,
      greenReceipt: () => null,
      needsNewHead: () => true,
      pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head }),
    });
    expect(result).toMatchObject({ form: true, adopted: [{ pr: 51, why: 'adopted from idle LAND-REPAIR-51' }] });
    const fleet = conductorOverflowFleet({
      dir: root, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now,
      repair: {
        prefix: 'LAND-REPAIR-', kind: 'land-repair', contract: repairCellContract, done: () => 'PR ready',
        progressMin: spec.form.repairProgressMin,
      },
    });
    const spawned = await fleet.spawn({ target: 'child-harness', owner: 'repair-elan', goal: result.units[0]!.goal });
    expect(spawned).toMatchObject({ ok: true, selection: { reason: expect.stringContaining('(queued)') } });
    expect(spawned).toMatchObject({ workerId: 'conductor:LAND-REPAIR-51@1' });
    expect(JSON.parse(readFileSync(path, 'utf8')).goals[id]).toMatchObject({
      status: 'routed', at: now.toISOString(), attempts: 1,
      previousRepairs: [{ status: 'failed', at, why: expect.stringContaining('superseded') }],
    });
    expect(await fleet.collect('conductor:LAND-REPAIR-51')).toMatchObject({ final: true, state: 'failed' });
    await fleet.stop('conductor:LAND-REPAIR-51', 'old owner stopped');
    expect(await fleet.collect('conductor:LAND-REPAIR-51@1')).toMatchObject({ final: false, state: 'working' });
    expect(await fleet.spawn({ target: 'child-harness', owner: 'second-elan', goal: result.units[0]!.goal })).toMatchObject({
      ok: true, workerId: 'conductor:LAND-REPAIR-51@1#second-elan',
    });

    const launched: Array<{ host: string; goals: readonly BatchGoalRow[] }> = [];
    const unexpected = () => { throw new Error('unexpected conductor port'); };
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected,
      readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
      brain: async () => null,
      hosts: () => ['host-a'],
      batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
      accountPin: () => ({ account: null, why: 'test' }),
      prView: pr => pr === 51 ? { state: 'OPEN', isDraft: false, head, branch: 'fleet/land-repair-51', title: 'fleet: repair' } : null,
      launch: (host, _batch, goals) => { launched.push({ host, goals }); return { ok: true, detail: 'launched' }; },
    };
    const conductor = { dir: root, now, runId: 'conductor-test', policy: loadFleetConductorPolicy(), ports };
    expect(await nodeWrite(conductor)).toMatchObject({ written: ['LAND-REPAIR-51:template'] });
    expect(nodeVerify(conductor)).toMatchObject({ pass: ['LAND-REPAIR-51'], fail: [] });
    expect(nodePlace(conductor).outcome).toBe('placed');
    expect(launched).toMatchObject([{ host: 'host-a', goals: [{ id: 'LAND-REPAIR-51', pr: 51 }] }]);
    expect(readLedger(conductor).goals[id]).toMatchObject({ status: 'placed', host: 'host-a' });
    expect(await fleet.collect('conductor:LAND-REPAIR-51@1')).toMatchObject({ state: 'working', tail: 'conductor placed on host-a' });
    expect(await fleet.collect('conductor:LAND-REPAIR-51')).toMatchObject({
      final: true, state: 'failed', result: { summary: expect.stringContaining('superseded by a new attempt for LAND-REPAIR-51') },
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a settled repair is queued again on the same head and retains its attempts', async () => {
  const root = conductorTestDir('repair-head-');
  try {
    const fleet = conductorOverflowFleet({
      dir: root, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now,
      repair: { prefix: 'LAND-REPAIR-', kind: 'land-repair', contract: repairCellContract, done: () => 'PR ready' },
    });
    const path = join(root, 'ledger.json');
    writeFileSync(path, JSON.stringify({ goals: {
      'LAND-REPAIR-51': { id: 'LAND-REPAIR-51', status: 'done', attempts: 3, pr: 51,
        title: 'PR #51 @ 123456789abc — refused review-must-fix: review failed' },
    } }));
    const spawn = (goal: string) => fleet.spawn({ target: 'child-harness', goal, owner: 'repair-elan' });
    const same = await spawn('PR #51 @ 123456789abc — refused review-must-fix: another refusal');
    expect(same).toMatchObject({ ok: true, workerId: 'conductor:LAND-REPAIR-51@1' });
    expect(await fleet.collect('conductor:LAND-REPAIR-51')).toMatchObject({ final: true, state: 'done' });
    const { goals } = JSON.parse(readFileSync(path, 'utf8'));
    expect(Object.keys(goals)).toEqual(['LAND-REPAIR-51']);
    expect(goals['LAND-REPAIR-51']).toMatchObject({ status: 'routed', attempts: 3, repairHead: '123456789abc' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
