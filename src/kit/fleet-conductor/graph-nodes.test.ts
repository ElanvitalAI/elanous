import { shipmentProof } from '../../ux-sim/sim-world/supervisors/goal-case-repair-c8df8fb1-19081-1-proof.js';
import { legacyMissionProof } from '../../ux-sim/sim-world/supervisors/goal-land-repair-64880-proof.js';
import { shipClosedRecovery, shipCut, shipDivergent, shipOccupied, shipRace } from '../../ux-sim/sim-world/supervisors/case-repair-c792e6e4-5036-1-rest-remaining.js';
import { closeFailure, failures, recordFailure } from '../failure-inbox/index.js';
import { bulkCloseFailures } from '../failure-inbox/index.js';
import { simWorldScenarios as closeWaitScene } from '../../ux-sim/sim-world/supervisors/failure-close-waits-for-conductor.js';
import { simWorldScenarios as mainTypesScene } from '../../ux-sim/sim-world/supervisors/goal-main-types-863382599387-proof.js';
import { closeQueueFiles } from './close-queue.js';
import { goalQueueFiles, queueGoalWrite } from './goal-queue.js';
import { sharedWriterGrids, takeQueuedGoals } from './graph-nodes.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { admittedWorkers } from '../../ux-sim/sim-world/fleet/admitted-workers.js';
import { appendHarvestRow, harvestPaths, parseHarvestRoutePolicy } from '../fleet-harvest-route/index.js';
import { runDoor } from '../fleet-harvest-route/door.js';
import { harvestProof } from '../../ux-sim/sim-world/supervisors/GOAL-FLEET-HARVEST-ROUTE-1-REWORK-PROOF.js';
import { harvestKpiLine } from '../../fed-state/harvest-kpi.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeShipRound } from './ship-round.js';
import { capsuleLaunchEnv, changeOperatorHostHold, dropGoalText, heldHostReason, heldHosts, hostBatchRoom, loadFleetConductorPolicy, reviveInfraCarded, missionStartupFailure, nodeAutopsy, nodeHarvest, nodePlace, nodeRead, nodeReport, nodeRoute, nodeVerify, nodeWrite, readLedger, registerManualShipBatch, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from './graph-nodes.js';
import { ENVIRONMENT_REFUSAL } from './body-environment.js';
import { loadFleetBatchPolicy, type BatchHost } from '../../worker/fleet-batch.js';
import { branchOf, classifyEnvelope, evidenceDone, inheritedContract, pickCandidates, salvageRepairOf, verifyGoal, writeGoal } from './index.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/goal-conductor-evidence-marker-hides-cell-door-proof.js';
import { measureGoalTimeout } from './execution-yield.js';
import { simWorldScenarios as reauthorScene } from '../../ux-sim/sim-world/supervisors/reauthor-inherits-goal-contract.js';
import { simWorldScenarios as postlandScene } from '../../ux-sim/sim-world/supervisors/GOAL-MISSION-HARVEST-POSTLAND-BUNDLE-FU-PROOF.js';
import { simWorldScenarios as closedPrRecheckScene } from '../../ux-sim/sim-world/supervisors/corefix-47158-b.js';
import { simWorldScenarios as unfinishedCheckScene } from '../../ux-sim/sim-world/fleet/fleet-unfinished-check-asked-again.js';
import { contractFromDocument } from '../goal-contract/index.js';
import { simCellContract } from '../../ux-sim/sim-world/fleet/cell-contract.js';
import { simWorldScenarios as spotGoalContract } from '../../ux-sim/sim-world/worker/fleet-conductor-spot-goal-contract.js';
import { simWorldScenarios as skipContractlessCells } from '../../ux-sim/sim-world/fleet/conductor-skip-contractless-cells.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { simWorldScenarios as mergedDoneScene } from '../../ux-sim/sim-world/fleet/fleet-pregate-merged-is-done.js';
import { runPregateRowCellFromGoal } from '../../ux-sim/sim-world/ops/pregate-row-cell-from-goal.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { world } from '../../ux-sim/sim-world/supervisors/goal-fleet-host-multi-batch-proof.js';
import { pregateVerdict } from './index.js';
import type { GitRun } from '../../git-fs/smart-run.js';
import { simWorldScenarios as allBodiesScene } from '../../ux-sim/sim-world/supervisors/capsule-push-check-all-bodies.js';
import { simWorldScenarios as mainRepairLightScene } from '../../ux-sim/sim-world/supervisors/main-repair-light-body.js';

test('main repair follows the capsule dispatch plan on a ready host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-repair-light-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await mainRepairLightScene[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mission harvest refuses bypassed push for direct PR and branch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-push-check-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await allBodiesScene[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('graph placement refuses an operator-held canary by name, reports once, and restores after release or expiry', () => {
  const w = world(undefined, 'canary-graph-hold', { goals: 1 });
  const d = w.d, host = d.ports.hosts(d.policy.placement.purpose)[0]!;
  const until = new Date(+d.now + 30 * 60_000).toISOString();
  changeOperatorHostHold(d, host, 'OP', { until, why: 'canary build' });
  const first = nodePlace(d), second = nodePlace({ ...d, runId: 'canary-graph-hold-second' });
  expect(JSON.stringify(first)).toContain('canary build');
  expect(JSON.stringify(second)).toContain('canary build');
  expect(heldHostReason(readLedger(d), host)).toBe('canary build');
  const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; host?: string });
  expect(events.filter(e => e.kind === 'operator-host-hold-unreleased' && e.host === host)).toHaveLength(1);
  changeOperatorHostHold(d, host, 'OP');
  expect(heldHosts(d, readLedger(d)).has(host)).toBe(false);
  expect(heldHostReason(readLedger(d), host)).toBeUndefined();
  changeOperatorHostHold(d, host, 'OP', { until, why: 'canary build' });
  expect(heldHosts({ now: new Date(until) }, readLedger(d)).has(host)).toBe(false);
});

test('HQ publishes a divergent retained commit without overwriting the original branch', () => {
  const root = mkdtempSync(join(tmpdir(), 'divergent-ship-'));
  try {
    const seen = shipDivergent(root);
    expect(seen.result.ok).toBe(true);
    if (!seen.result.ok) throw Error(seen.result.detail);
    expect(seen.result.pr).toBe(42);
    expect(seen.result.branch).toMatch(/^fleet\/cell-/);
    expect(seen.original).toBe(seen.other);
    expect(seen.published).toBe(seen.head);
    expect(seen.createdHead).toBe(seen.result.branch);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HQ concurrent same-head attempts publish one branch and one PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'race-same-'));
  try {
    const seen = await shipRace(root, true);
    expect(seen.results.every(r => r.ok)).toBe(true);
    expect(seen.refs.length).toBe(2);
    expect(seen.refs).toContain(`fleet/cell ${seen.other}`);
    expect(seen.refs).toContain(`fleet/cell-${seen.head} ${seen.head}`);
    expect(seen.prs).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('HQ concurrent different heads and an interrupted retry retain each commit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'race-other-'));
  try {
    const seen = await shipRace(join(root, 'race'), false);
    expect(seen.results.every(r => r.ok)).toBe(true);
    expect(seen.refs.length).toBe(3);
    expect(seen.refs).toContain(`fleet/cell ${seen.other}`);
    expect(seen.refs).toContain(`fleet/cell-${seen.head} ${seen.head}`);
    expect(seen.refs).toContain(`fleet/cell-${seen.second} ${seen.second}`);
    expect(seen.prs).toBe(2);
    const cut = await shipCut(join(root, 'cut'));
    expect(cut.cut.ok).toBe(false);
    expect(cut.resumed.ok).toBe(true);
    expect(cut.refs.length).toBe(2);
    expect(cut.refs).toContain(`fleet/cell ${cut.other}`);
    expect(cut.refs).toContain(`fleet/cell-${cut.head} ${cut.head}`);
    expect(cut.prs).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('HQ does not overwrite an occupied recovery branch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'occupied-ship-'));
  try {
    const seen = await shipOccupied(root);
    expect(seen.result.ok).toBe(true);
    if (!seen.result.ok) throw Error(seen.result.detail);
    expect(seen.occupied).toBe(seen.other);
    expect(seen.result.branch).toBe(`fleet/cell-${seen.head}-1`);
    expect(seen.refs).toContain(`fleet/cell-${seen.head}-1 ${seen.head}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('HQ reuses a closed PR for an already published recovery branch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'closed-ship-'));
  try {
    const seen = await shipClosedRecovery(root);
    expect(seen.result.ok).toBe(true);
    if (!seen.result.ok) throw Error(seen.result.detail);
    expect(seen.result.pr).toBe(19);
    expect(seen.result.branch).toBe(`fleet/cell-${seen.head}`);
    expect(seen.prs).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('HQ reports rejection of the fresh branch rather than claiming a PR', () => {
  const root = mkdtempSync(join(tmpdir(), 'rejected-ship-'));
  try {
    const seen = shipDivergent(root, true);
    expect(seen.result.ok).toBe(false);
    if (seen.result.ok) throw Error('rejected push reported success');
    expect(seen.result.detail).toContain('push:');
    expect(seen.original).toBe(seen.other);
    expect(seen.createdHead).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('publication scene has no duplicate TypeScript bindings', () => {
  const scene = join(import.meta.dir, '../../ux-sim/sim-world/supervisors/case-repair-c792e6e4-5036-1-rest-remaining.ts');
  const result = Bun.spawnSync(['./node_modules/.bin/tsgo', '--ignoreConfig', '--noEmit', '--noResolve', '--skipLibCheck', '--target', 'esnext', '--module', 'esnext', scene]);
  const diagnostics = result.stdout.toString() + result.stderr.toString();
  // noResolve intentionally reports missing types; this proves the compiler reached the scene.
  expect(result.exitCode).toBe(1);
  expect(diagnostics).toContain('TS2591');
  expect(diagnostics).not.toContain('TS2300');
});

test('fleet conductor graph nodes load through the runtime import closure', () => {
  expect(typeof loadFleetConductorPolicy).toBe('function');
  const source = readFileSync(join(import.meta.dir, 'graph-nodes.ts'), 'utf8');
  expect(source.match(/^import \{ createHash \} from 'node:crypto';$/gm)).toHaveLength(1);
});

test('a conductor pin carries the brain but cannot stamp the remote capsule root', () => {
  const policy = loadFleetConductorPolicy();
  const brain = { ELANOUS_LLM_MODEL: 'hq:fixture', ELANOUS_LLM_PROVIDER: 'auto',
    ELANOUS_BRAIN_RELAY_URL: 'https://relay.invalid', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fixture:fallback' };
  const pin = { account: null, why: 'fixture', env: { ...brain, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
    ELANOUS_STATE_DIR: '/fixture/.elanous-test', ELANOUS_STATE_DIR_SOURCE: 'derived' } };
  expect(capsuleLaunchEnv(policy, pin, true)).toEqual({ ...brain, ...policy.ship.env, ELANOUS_CAPSULE_PROD_DISPATCH: '1' });
});

test('FLEET-GOAL-TIMEOUT-90-YIELD: the dominant phase of a 90-minute capsule is cut and boundary timings are not', () => {
  const timedOut = measureGoalTimeout([
    // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    { phase: 'boot', minutes: 2 },
    // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    { phase: 'install', minutes: 4 },
    // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    { phase: 'agent', minutes: 82 },
    // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    { phase: 'tests', minutes: 3 },
  ]);
  // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(timedOut).toMatchObject({ totalMinutes: 91, cut: { phase: 'agent', minutes: 82 } });

  const boundary = measureGoalTimeout([
    // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    { phase: 'boot', minutes: 45 },
    // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    { phase: 'agent', minutes: 45 },
  ]);
  // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(boundary).toMatchObject({ totalMinutes: 90, dominant: { phase: 'boot', minutes: 45 }, cut: null });

  expect(measureGoalTimeout([])).toEqual({ error: 'no phase timings' });
  // 출처: #45693 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(measureGoalTimeout([{ phase: 'network', minutes: 91 }])).toEqual({ error: 'unknown phase: network' });
  expect(measureGoalTimeout([{ phase: 'agent', minutes: Number.NaN }])).toEqual({ error: 'invalid duration for agent' });
});

test('legacy native mission receipt is harvested and published once', async () => {
  const dir = conductorTestDir('legacy-ship-');
  try {
    expect(await legacyMissionProof(dir)).toEqual({ selected: 'capsule/legacy', queued: [123], again: [], calls: ['capsule/legacy'], status: 'done' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('legacy mission fallback refuses failed, mismatched, unsafe and non-final receipts', async () => {
  const dir = conductorTestDir('legacy-refuse-');
  try {
    for (const [name, options] of Object.entries({ failed: { status: 'failed' as const }, wrong: { summary: 'CAPSULE_SHIP OTHER branch=capsule/a' }, unsafe: { summary: 'CAPSULE_SHIP CELL branch=../../etc' }, nonfinal: { summary: 'CAPSULE_SHIP CELL branch=capsule/a\nunfinished' }, malformed: { summary: 'CAPSULE_SHIP CELL branch=capsule/a head=unknown' }, empty: { summary: '' }, relay: { native: false } })) {
      const result = await legacyMissionProof(join(dir, name), options);
      expect([result.selected, result.queued, result.calls]).toEqual([null, [], []]);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('harvest selects the complete receipt rather than a truncated branch', async () => {
  expect(await shipmentProof(tmpdir())).toEqual({ selected: 'capsule/complete-branch', bounded: true, fragment: null, calls: ['capsule/complete-branch'] });
});

test('manual ship batch is registered once and harvested through the HQ ship port', async () => {
  const dir = conductorTestDir('fleet-manual-');
  try {
    const now = new Date('2026-12-11T09:00:00Z');
    const policy = loadFleetConductorPolicy();
    const calls: string[] = [];
    const ports = { hosts: () => ['spot'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'goal', state: 'done', summary: 'CAPSULE_SHIP goal branch=capsule/test head=abcdef1234567890' }] }),
      shipToHq: ({ branch }: { branch: string }) => { calls.push(branch); return { ok: true, pr: 123, head: 'abcdef1234567890' }; },
    } as unknown as ConductorPorts;
    const d = { dir, now, policy, ports, runId: 'test' };
    const input = { id: 'manual', host: 'spot', env: policy.ship.env, goals: [{ id: 'goal', title: 'goal' }] };
    expect(registerManualShipBatch(d, input)).toBe(true);
    expect(registerManualShipBatch(d, input)).toBe(false);
    nodeHarvest(d);
    expect((await nodeShipRound(d)).queued).toEqual([123]);
    expect(calls).toEqual(['capsule/test']);
    expect(readLedger(d).goals.goal?.status).toBe('done');
    expect(registerManualShipBatch(d, { ...input, id: 'other', env: {} })).toBe(false);
    expect(registerManualShipBatch(d, { ...input, id: 'other', goals: [{ id: 'goal', title: 'collision' }] })).toBe(false);
    nodeHarvest(d);
    expect((await nodeShipRound(d)).queued).toEqual([]);
    expect(calls).toEqual(['capsule/test']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cell-door plans are candidates, conductor pass evidence is not', () => {
  const policy = loadFleetConductorPolicy();
  const row = (id: string, doneCriterion: string) => ({ id, title: id, status: 'yellow', priority: 'P1', doneCriterion, contract: simCellContract(id) });
  const items = [
    row('PLAN-CELL', 'Works · 완료 경계 증거 명령: eln sim run supervisors/GOAL-PLAN-CELL-PROOF --cell PLAN-CELL'),
    row('PASSED-CELL', 'Works · 완료 증거 명령: eln sim run supervisors/GOAL-PASSED-CELL-PROOF --cell PASSED-CELL (sim 장면 PR #123 · 착지 뒤 유효)'),
  ];
  expect(pickCandidates('0.4.25', items, new Set(), policy, 10).map(x => x.id)).toEqual(['PLAN-CELL']);
});

test('only a completed PR proof counts, including after a planned proof', async () => {
  const policy = loadFleetConductorPolicy();
  const plan = 'Works · 완료 경계 증거 명령: eln sim run supervisors/GOAL-PLAN-CELL-PROOF --cell PLAN-CELL';
  expect(evidenceDone(plan, 'PLAN-CELL', 'supervisors', 42, policy)).toContain('sim 장면 PR #42');
  expect(evidenceDone(`${plan} · 완료 증거 명령: eln sim run supervisors/PLAN-CELL --cell PLAN-CELL (sim 장면 PR #42 · 착지 뒤 유효)`, 'PLAN-CELL', 'supervisors', 42, policy)).toBeNull();
  for (const bad of ['', 'unknown', 'timeout', 'eln sim run x (sim 장면 PR #unknown)', 'eln sim run x (sim 장면 PR #)', '완료 경계 증거 명령: eln sim run x']) {
    const item = { id: 'EDGE-CELL', title: 'edge', status: 'yellow', priority: 'P1', doneCriterion: bad, contract: simCellContract('EDGE-CELL') };
    expect(pickCandidates('0.4.25', [item], new Set(), policy, 10).map(x => x.id)).toEqual(['EDGE-CELL']);
  }
});

test('nodeRead applies refill exclusions in the isolated conductor scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'conductor-evidence-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as import('../../ux-sim/sim-world/types.js').SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT (12-11: 27 hand missions ⊕ every capsule LAND-REPAIR goal refused at launch by principles-lint
// core-edge-proof — the cell carried a contract, the goal text dropped it)
test('contract: the cell\'s goal-contract@1 rides the goal as ## CONTRACT · a cell without one is refused at verify, never launched', () => {
  const items = [
    { id: 'WITH-CONTRACT', title: 't', status: 'yellow', priority: 'P0', doneCriterion: 'd', contract: simCellContract('WITH-CONTRACT') },
    { id: 'NO-CONTRACT', title: 't', status: 'yellow', priority: 'P0', doneCriterion: 'd' },
    { id: 'HALF-CONTRACT', title: 't', status: 'yellow', priority: 'P0', doneCriterion: 'd', contract: { contract: 'goal-contract@1', core: simCellContract('X').core } },
  ];
  const policy = loadFleetConductorPolicy();
  const c = pickCandidates('0.4.12', items, new Set(), policy, 10);
  expect(c.map(x => [x.id, !!x.contract])).toEqual([['WITH-CONTRACT', true], ['NO-CONTRACT', false], ['HALF-CONTRACT', false]]);
  const good = writeGoal(c[0]!, 'Do it.', policy);
  expect(contractFromDocument(good)).toEqual({ value: simCellContract('WITH-CONTRACT') });
  expect(verifyGoal('WITH-CONTRACT', good, policy)).toEqual([]);
  expect(verifyGoal('NO-CONTRACT', writeGoal(c[1]!, 'Do it.', policy), policy))
    .toEqual(['contract: Add one ## CONTRACT section with fenced YAML — the cell has no complete goal-contract@1 on the board']);
  // a salvaged draft's repair goal carries the LAND-REPAIR cell contract (land-graph repair-cell)
  const repair = salvageRepairOf({ id: 'OP-Y', version: '0.4.12', priority: 'P0', title: 't', done: 'd', world: 'ops' }, 45398, 'salvaged-draft', policy)!;
  expect(repair.contract?.core[0]?.proof.ref).toBe('supervisors/GOAL-LAND-REPAIR-45398-PROOF');
  expect(verifyGoal('LAND-REPAIR-45398', writeGoal(repair, 'Fix it.', policy), policy)).toEqual([]);
});

test('worker implement and sim-scene attempts use distinct branch names and preserve HEAD in the publish instruction', () => {
  const policy = loadFleetConductorPolicy();
  const candidate = { id: 'CASE-REPAIR-C792E6E4-5036-1-REST-REMAINING', version: '0.4.31', priority: 'P0', title: 'publish', done: 'publish', kind: 'implement', world: 'supervisors' } as const;
  const firstBranch = branchOf(candidate, 'attempt-0-run-a');
  const retryBranch = branchOf(candidate, 'attempt-1-run-b');
  expect(branchOf(candidate)).toBe('fleet/implement-case-repair-c792e6e4-5036-1-rest-remaining');
  expect(firstBranch).toBe('fleet/implement-case-repair-c792e6e4-5036-1-rest-remaining-attempt-0-run-a');
  expect(retryBranch).toBe('fleet/implement-case-repair-c792e6e4-5036-1-rest-remaining-attempt-1-run-b');
  expect(firstBranch).not.toBe(retryBranch);
  const goal = writeGoal(candidate, 'publish', policy, '', firstBranch);
  expect(goal).toContain(`git push -u origin HEAD:refs/heads/${firstBranch}`);
  expect(goal).toContain('keep HEAD');
  expect(goal).toContain('fresh name');
});

test('contract: ledger goals written before the contract take it from the board — even on a full queue (no room) — and a contractless verified goal is rewritten before any launch (terra r1)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-contract-backfill-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  try {
    const policy = loadFleetConductorPolicy();
    const now = new Date('2026-12-11T16:00:00Z');
    const row = (id: string, status: string, extra: Partial<GoalRow> = {}): GoalRow => ({ id, version: '0.4.12', kind: 'implement', world: 'ops', priority: 'P0', title: `${id} title`,
      done: `${id} works`, route: 'goal', why: 'old', status: status as GoalRow['status'], attempts: 0, at: '2026-12-11T15:00:00.000Z', triedHosts: [], ...extra });
    const legacyText = writeGoal({ id: 'OLD-VERIFIED', version: '0.4.12', priority: 'P0', title: 't', done: 'd', kind: 'implement', world: 'ops' }, 'Do it.', policy);
    const ledger = { goals: {
      'OLD-VERIFIED': row('OLD-VERIFIED', 'verified', { goal: legacyText, brain: 'template' }),
      'OLD-ROUTED': row('OLD-ROUTED', 'routed'),
      'OLD-CARDED': row('OLD-CARDED', 'carded', { cls: 'unclassified', summary: 'mission startup failed before receipt' }),
      'OLD-PLACED': row('OLD-PLACED', 'placed'),
      'NO-CELL-CONTRACT': row('NO-CELL-CONTRACT', 'verified', { goal: legacyText.replaceAll('OLD-VERIFIED', 'NO-CELL-CONTRACT') }),
      'ASK-NO-CONTRACT': row('ASK-NO-CONTRACT', 'verified', { goal: 'ask goal text', askRunId: 'run-ask-1', askHost: 'spot-1' }),
    }, batches: {}, pregates: {} };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const board = ['OLD-VERIFIED', 'OLD-ROUTED', 'OLD-CARDED', 'OLD-PLACED'].map(id => ({ id, title: `${id} title`, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, contract: simCellContract(id) }));
    const launched: string[] = [];
    let hosts: string[] = [];   // tick 1: no host at all → want 0 (a full queue) — the boards are still read for the contracts
    const ports = {
      boards: () => ['0.4.12'], throughput: () => ({ lands: 9, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
      comebackInstallAt: () => '2026-12-11T15:30:00Z', boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }),
      brain: async () => null, hosts: (purpose: string) => (purpose === 'ta-launch' ? hosts : []), preemptible: () => true, accountPin: () => ({ account: null, why: 'test' }),
      launch: (_h: string, _b: string, goals: ReadonlyArray<{ id: string; goal?: string }>) => { launched.push(...goals.map(g => `${g.id}:${'error' in contractFromDocument(g.goal ?? '') ? 'no-contract' : 'contract'}`)); return { ok: true, detail: 'ok' }; },
      readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'test' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    } as unknown as ConductorPorts;
    const d = { dir, now, policy, ports, runId: 'tick-1' };
    expect((await nodeRead(d)).want).toBe(0);
    let l = readLedger(d);
    expect(Object.fromEntries(Object.values(l.goals).map(g => [g.id, [g.status, !!g.contract]]))).toEqual({
      'OLD-VERIFIED': ['routed', true], 'OLD-ROUTED': ['routed', true], 'OLD-CARDED': ['carded', true], 'OLD-PLACED': ['placed', false], 'NO-CELL-CONTRACT': ['routed', false],
      'ASK-NO-CONTRACT': ['failed', false],
    });
    nodeRoute(d); await nodeWrite(d); nodeVerify(d);
    l = readLedger(d);
    expect([l.goals['OLD-VERIFIED']!.status, l.goals['OLD-ROUTED']!.status, l.goals['OLD-CARDED']!.status, l.goals['NO-CELL-CONTRACT']!.status])
      .toEqual(['verified', 'verified', 'verified', 'card']);
    hosts = ['spot-1', 'spot-2', 'spot-3'];
    nodePlace({ ...d, runId: 'tick-2' });
    expect(launched.sort()).toEqual(['OLD-CARDED:contract', 'OLD-ROUTED:contract', 'OLD-VERIFIED:contract']);
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(x => x.includes('"kind":"ask-refused"')).length).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mission startup failure: the launch.log tail names the cause · the autopsy retries it (never a person\'s card)', () => {
  const policy = loadFleetConductorPolicy();
  expect(missionStartupFailure('{"missionId":"x"}')).toBeNull();
  expect(missionStartupFailure('failed')).toBe('mission startup failed before receipt');
  const lint = missionStartupFailure('failed\nPrinciplesRefusedError: principles-lint core-edge-proof @launch · mission run: Add one ## CONTRACT section')!;
  expect(lint).toBe('mission startup failed before receipt: PrinciplesRefusedError: principles-lint core-edge-proof @launch · mission run: Add one ## CONTRACT section');
  expect(classifyEnvelope(lint, policy)).toEqual({ cls: 'launch-contract-refused', action: 'retry', organ: null });
  const race = missionStartupFailure("failed\nerror: cannot lock ref 'refs/remotes/origin/main': is at 57d0 but expected 44e4\nfleet checkout: ~/fleet-repo could not move to origin/main")!;
  expect(classifyEnvelope(race, policy)).toEqual({ cls: 'checkout-race', action: 'retry', organ: null });
  expect(classifyEnvelope('mission startup failed before receipt', policy)).toEqual({ cls: 'mission-startup-failed', action: 'retry', organ: null });
  // the cause is the END of a long log (terra r1): 2 KB of install noise before the refusal keeps the refusal
  const long = missionStartupFailure(`failed\n${'npm notice noise\n'.repeat(120)}PrinciplesRefusedError: principles-lint core-edge-proof @launch · mission run`)!;
  expect(long.endsWith('PrinciplesRefusedError: principles-lint core-edge-proof @launch · mission run')).toBe(true);
  expect(classifyEnvelope(long, policy).cls).toBe('launch-contract-refused');
});

test('RELAY-MISSION-BACKEND-FAILOVER: the three relay hand-mission failures of 12-11 (36 cards «unclassified») are retried', () => {
  const policy = loadFleetConductorPolicy();
  expect(classifyEnvelope('Error: agent exited with code 1: no tool ran on this host', policy)).toEqual({ cls: 'relay-no-tool', action: 'retry', organ: null });
  expect(classifyEnvelope('Error: agent exited with code 1: no tool ran on this host (backends tried: agy: no tool ran on this host · codex: no tool ran on this host)', policy).cls).toBe('relay-no-tool');
  expect(classifyEnvelope('Error: agent exited with code 1: max turns', policy)).toEqual({ cls: 'relay-max-turns', action: 'retry', organ: null });
  expect(classifyEnvelope('Error: agent exited with code 1: HQ relay returned no final answer', policy)).toEqual({ cls: 'relay-no-answer', action: 'retry', organ: null });
  expect(classifyEnvelope('mission startup failed before receipt: fatal: invalid reference: FETCH_HEAD', policy)).toEqual({ cls: 'checkout-race', action: 'retry', organ: null });
});

test('AUTOPSY-BRAIN-SUPPLY-NONE: a capsule whose brain supply gave no tool-calling brain is retried, never a person\'s card (12-12: 259 dead cards)', () => {
  const policy = loadFleetConductorPolicy();
  // the whole line · and the two cuts the ledger summary keeps (head cut · tail cut)
  const whole = 'brain supply: no brain supplied for code (fleet-batch@aws2#4173030 · DESKTOP-GITHUB-RELEASE-MIRROR): agy:gemini-4-hydrogen-medium — tool calls 0 — the brain answered but never called a tool · gpt-6.1-terra — openai-codex unavailable: run `elanous login openai-codex` or set `llm.apiKey`';
  expect(classifyEnvelope(whole, policy)).toEqual({ cls: 'brain-supply-none', action: 'retry', organ: null });
  expect(classifyEnvelope('HOT-FILE-SPLIT-PAGE-4F4D30,HOT-FILE-SPLIT-SIDEBARNAV-4905E3): agy:gemini-4-hydrogen-medium — tool calls 0 — the brain answe', policy).cls).toBe('brain-supply-none');
  expect(classifyEnvelope('brain supply: no brain supplied for code (fleet-batch@msb1#14123 · LAND-REPAIR-45', policy).cls).toBe('brain-supply-none');
  // a person's card stays a person's card
  expect(classifyEnvelope('incomplete blocked · terminal gate-failed (failed)', policy).action).toBe('human');
});

test('scene worker/FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: the real nodes ship a contracted goal the launch lint accepts · a contractless cell is skipped', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-spot-contract-'));
  try {
    const ctx = { universeRoot, recorder: { step: () => undefined, event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await spotGoalContract[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('places two implementation goals on idle spots and three repairs locally in one tick', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-spot-eligible-first-'));
  try {
    const now = new Date('2026-12-11T15:40:00.000Z');
    const policy = loadFleetConductorPolicy();
    const coresPerBatch = policy.placement.hostCoresPerBatch;
    const repairKind = policy.board.kinds.find(k => k.repairsPr)?.kind ?? 'land-repair';
    const batchPolicy = loadFleetBatchPolicy();
    const perCapsuleMb = batchPolicy.capsuleRssMb + batchPolicy.testPeakMb;
    const measuredHost = (hostname: string, cpus: number, ramSlots: number): BatchHost => {
      const ramMb = perCapsuleMb * ramSlots + batchPolicy.osReserveMb;
      return { hostname, cpus, load1: 0, totalRamMb: ramMb, freeRamMb: ramMb };
    };
    const mkGoal = (id: string, kind: string, offsetSec: number, extra: Partial<GoalRow> = {}): GoalRow => ({
      id,
      version: '0.4.12',
      kind,
      world: 'fleet',
      priority: 'P0',
      title: id,
      done: `${id} done`,
      route: 'goal',
      why: 'test',
      status: 'verified',
      attempts: 0,
      at: new Date(now.getTime() + offsetSec * 1000).toISOString(),
      goal: `Goal ${id}`,
      triedHosts: [],
      ...extra,
    });
    const mkPorts = (over: Partial<ConductorPorts>): ConductorPorts => ({
      boards: () => ['0.4.12'],
      throughput: () => ({ lands: null, target: null }),
      boardList: () => [],
      boardSet: () => true,
      brain: async () => null,
      hosts: () => [],
      accountPin: () => ({ account: null, why: 'test' }),
      launch: () => ({ ok: true, detail: 'launched' }),
      readBatch: () => null,
      pregateStart: () => ({ ok: true, detail: 'test' }),
      pregatePoll: () => null,
      // FLEET-NO-PUSH-FOREIGN-PR: the repaired PRs here are the fleet's own branches
      prView: (pr) => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40), branch: `fleet/land-repair-${pr}`, title: `fleet: repair ${pr}`, labels: [] }),
      prReady: () => false,
      mail: () => false,
      ...over,
    });
    const write = (dir: string, ledger: Ledger) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    };

    // Case 1: 1 local host with 3 batch rooms (listed first) + 4 idle spots; 2 implement + 3 land-repair
    const dir1 = join(root, 'mixed-tick');
    const spotNames = ['spot-1', 'spot-2', 'spot-3', 'spot-4'] as const;
    const hostFacts1: Record<string, BatchHost> = {
      'local-1': measuredHost('local-1', coresPerBatch * 3, 3),
      ...Object.fromEntries(spotNames.map(h => [h, measuredHost(h, coresPerBatch, 1)])),
    };
    const launched1: Array<{ host: string; goals: string[] }> = [];
    const d1: ConductorDeps = {
      now,
      dir: dir1,
      runId: 'run-mixed-tick',
      policy,
      ports: mkPorts({
        hosts: admittedWorkers(['local-1', ...spotNames]),
        preemptible: (h) => h.startsWith('spot-'),
        batchHost: (h) => hostFacts1[h] ?? null,
        launch: (host: string, _b: string, goals: readonly BatchGoalRow[]) => {
          launched1.push({ host, goals: goals.map(g => g.id) });
          return { ok: true, detail: 'launched' };
        },
      }),
    };
    const mixedGoals = [
      mkGoal('OP-IMPL-1', 'implement', 1),
      mkGoal('OP-IMPL-2', 'implement', 2),
      mkGoal('LAND-REPAIR-101', repairKind, 3),
      mkGoal('LAND-REPAIR-102', repairKind, 4),
      mkGoal('LAND-REPAIR-103', repairKind, 5),
    ];
    write(dir1, { goals: Object.fromEntries(mixedGoals.map(g => [g.id, g])), batches: {}, pregates: {} });
    expect(hostBatchRoom(d1, readLedger(d1), 'local-1').cap).toBe(3);
    const out1 = nodePlace(d1);
    const after1 = readLedger(d1);
    expect(out1.outcome).toBe('placed');
    expect(out1.left).toBe(0);
    expect(Object.fromEntries(mixedGoals.map(g => [g.id, after1.goals[g.id]?.host ?? null]))).toEqual({
      'OP-IMPL-1': 'spot-1',
      'OP-IMPL-2': 'spot-2',
      'LAND-REPAIR-101': 'local-1',
      'LAND-REPAIR-102': 'local-1',
      'LAND-REPAIR-103': 'local-1',
    });
    expect(launched1).toEqual([
      { host: 'spot-1', goals: ['OP-IMPL-1'] },
      { host: 'local-1', goals: ['LAND-REPAIR-103', 'LAND-REPAIR-102', 'LAND-REPAIR-101'] },   // the newest red first
      { host: 'spot-2', goals: ['OP-IMPL-2'] },
    ]);

    // Case 2: no idle spot (all held / busy / hot) → cell goals go to local hosts in route order
    const dir2 = join(root, 'no-idle-spot');
    const hostFacts2: Record<string, BatchHost | null> = {
      'local-1': measuredHost('local-1', coresPerBatch, 1),
      'local-2': measuredHost('local-2', coresPerBatch, 1),
      'spot-held': measuredHost('spot-held', coresPerBatch, 1),
      'spot-busy': measuredHost('spot-busy', coresPerBatch, 1),
      'spot-hot': null,
    };
    const d2: ConductorDeps = {
      now,
      dir: dir2,
      runId: 'run-no-idle-spot',
      policy,
      ports: mkPorts({
        hosts: admittedWorkers(['local-1', 'local-2', 'spot-held', 'spot-busy', 'spot-hot'], { 'spot-hot': 1 }),
        preemptible: (h) => h.startsWith('spot-'),
        batchHost: (h) => hostFacts2[h] ?? null,
      }),
    };
    write(dir2, {
      goals: {
        'OP-FALLBACK-1': mkGoal('OP-FALLBACK-1', 'implement', 1),
        'OP-FALLBACK-2': mkGoal('OP-FALLBACK-2', 'implement', 2),
      },
      batches: {
        'fc-busy-spot': { id: 'fc-busy-spot', host: 'spot-busy', goals: ['OTHER-GOAL'], at: now.toISOString(), state: 'placed', account: null },
      },
      pregates: {},
      hostHolds: {
        'spot-held': { until: new Date(now.getTime() + 30 * 60_000).toISOString(), why: 'infra hold', at: now.toISOString() },
      },
    });
    const out2 = nodePlace(d2);
    const after2 = readLedger(d2);
    expect(out2.outcome).toBe('placed');
    expect(out2.left).toBe(0);
    expect({
      'OP-FALLBACK-1': after2.goals['OP-FALLBACK-1']?.host ?? null,
      'OP-FALLBACK-2': after2.goals['OP-FALLBACK-2']?.host ?? null,
    }).toEqual({ 'OP-FALLBACK-1': 'local-1', 'OP-FALLBACK-2': 'local-2' });

    // Case 3: failed spot launch spills to local in the same tick
    const dir3 = join(root, 'spot-spillover');
    const tried3: string[] = [];
    const d3: ConductorDeps = {
      now,
      dir: dir3,
      runId: 'run-spot-spillover',
      policy,
      ports: mkPorts({
        hosts: admittedWorkers(['local-1', 'spot-fail']),
        preemptible: (h) => h.startsWith('spot-'),
        batchHost: (h) => measuredHost(h, coresPerBatch, 1),
        launch: (host: string) => {
          tried3.push(host);
          return host === 'spot-fail' ? { ok: false, detail: 'ssh connection refused' } : { ok: true, detail: 'launched' };
        },
      }),
    };
    write(dir3, { goals: { 'OP-SPILL-1': mkGoal('OP-SPILL-1', 'implement', 1) }, batches: {}, pregates: {} });
    const out3 = nodePlace(d3);
    expect(out3.outcome).toBe('placed');
    expect(tried3).toEqual(['spot-fail', 'local-1']);
    expect(readLedger(d3).goals['OP-SPILL-1']?.host ?? null).toBe('local-1');

    // Case 4: a preemptible spot already running 1 batch (even with remaining room & slots, no hold, no overload)
    // is NOT idle, so an available local host listed first receives the new implementation goal first.
    const dir4 = join(root, 'running-spot-with-room');
    const hostFacts4: Record<string, BatchHost> = {
      'local-1': measuredHost('local-1', coresPerBatch, 1),
      'spot-running': measuredHost('spot-running', coresPerBatch * 2, 2),
    };
    const launched4: Array<{ host: string; goals: string[] }> = [];
    const d4: ConductorDeps = {
      now,
      dir: dir4,
      runId: 'run-running-spot-with-room',
      policy,
      ports: mkPorts({
        hosts: admittedWorkers(['local-1', 'spot-running']),
        preemptible: (h) => h.startsWith('spot-'),
        batchHost: (h) => hostFacts4[h] ?? null,
        launch: (host: string, _b: string, goals: readonly BatchGoalRow[]) => {
          launched4.push({ host, goals: goals.map(g => g.id) });
          return { ok: true, detail: 'launched' };
        },
      }),
    };
    write(dir4, {
      goals: { 'OP-IMPL-NEW': mkGoal('OP-IMPL-NEW', 'implement', 1) },
      batches: {
        'fc-running-spot': { id: 'fc-running-spot', host: 'spot-running', goals: ['OTHER-GOAL'], at: now.toISOString(), state: 'placed', account: null },
      },
      pregates: {},
    });
    expect(hostBatchRoom(d4, readLedger(d4), 'spot-running')).toEqual({ cap: 2, placed: 1, left: 1 });
    const out4 = nodePlace(d4);
    expect(out4.outcome).toBe('placed');
    expect(launched4[0]?.host).toBe('local-1');
    expect(readLedger(d4).goals['OP-IMPL-NEW']?.host ?? null).toBe('local-1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('REAUTHOR-INHERITS-GOAL-CONTRACT: contract order goal text → row (board) contract → the repair kind template · none = null', () => {
  const policy = loadFleetConductorPolicy();
  const a = simCellContract('A'); const b = simCellContract('B');
  const text = writeGoal({ id: 'A', version: '0.4.13', priority: 'P0', title: 't', done: 'd', kind: 'implement', world: 'ops', contract: a }, 'Do it.', policy);
  expect(inheritedContract({ id: 'A', kind: 'implement', goal: text, contract: b }, policy)).toEqual({ contract: a, source: 'goal' });
  expect(inheritedContract({ id: 'A', kind: 'implement', goal: 'no contract here', contract: b }, policy)).toEqual({ contract: b, source: 'board' });
  expect(inheritedContract({ id: 'LAND-REPAIR-123', kind: 'land-repair' }, policy)?.source).toBe('template');
  expect(inheritedContract({ id: 'LAND-REPAIR-x', kind: 'land-repair' }, policy)).toBeNull();
  expect(inheritedContract({ id: 'PLAIN', kind: 'implement' }, policy)).toBeNull();
});

test('REAUTHOR-INHERITS-GOAL-CONTRACT: re-authorings are counted per row in total — a revive counts one (never resets) · spent = stays carded', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-reauthor-revive-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  try {
    const policy = loadFleetConductorPolicy();
    const max = policy.autopsy.reauthorMax!;
    expect(max).toBeGreaterThan(0);
    const d = { dir, now: new Date('2026-12-12T05:00:00Z'), policy, ports: {} as ConductorPorts, runId: 'reauthor-count' };
    const contract = simCellContract('R');
    const goal = writeGoal({ id: 'R', version: '0.4.13', priority: 'P0', title: 't', done: 'd', kind: 'implement', world: 'ops', contract }, 'Do it.', policy);
    const g: GoalRow = { id: 'R', version: '0.4.13', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status: 'carded', attempts: 0, at: '2026-12-12T04:00:00Z', triedHosts: [], goal, reauthors: max - 2 };
    expect(dropGoalText(d, g, true)).toEqual({ contract: 'goal' });
    expect([g.reauthors, g.goal, g.contract]).toEqual([max - 1, undefined, contract]);
    // a revive: attempts back to 0 · it is one re-authoring (never a reset) · the contract stays
    const infra = 'No space left on device';
    const carded = (x: GoalRow): GoalRow => ({ ...x, status: 'carded', attempts: 3, goal: 'text again', summary: infra, failureHistory: [infra], failureHistoryComplete: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { R: carded(g) }, batches: {}, pregates: {} }));
    reviveInfraCarded(d);
    const after = readLedger(d).goals.R!;
    expect([after.status, after.attempts, after.reauthors, after.contract]).toEqual(['routed', 0, max, contract]);
    // spent in total → a second revive leaves it carded with its text, and says so
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { R: carded(after) }, batches: {}, pregates: {} }));
    reviveInfraCarded(d);
    const spent = readLedger(d).goals.R!;
    expect([spent.status, spent.attempts, spent.reauthors, spent.goal]).toEqual(['carded', 3, max, 'text again']);
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).toContain('"kind":"reauthor-spent"');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scene supervisors/REAUTHOR-INHERITS-GOAL-CONTRACT: a recarded / rewritten goal keeps its contract when the board cell has none → verify passes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-reauthor-'));
  try {
    const ctx = { universeRoot, recorder: { step: () => undefined, event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await reauthorScene[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('REAUTHOR-INHERITS-GOAL-CONTRACT: a row whose goal text carries contract A while its board cell carries a different B keeps A through read → route → write → verify (terra r3)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-reauthor-ab-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  try {
    const policy = loadFleetConductorPolicy();
    const A = simCellContract('AB-ROW'); const B = simCellContract('AB-OTHER');
    const goal = writeGoal({ id: 'AB-ROW', version: '0.4.13', priority: 'P0', title: 't', done: 'd', kind: 'implement', world: 'ops', contract: A }, 'Do it.', policy);
    const row: GoalRow = { id: 'AB-ROW', version: '0.4.13', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: 'placed', status: 'carded',
      cls: 'unclassified', attempts: 1, at: '2026-12-12T04:00:00Z', triedHosts: [], goal, summary: 'over 40 min · incomplete blocked · stopped: goal timeout: over 40 min · turns 9' };
    // a second row: a verified goal text without any contract, whose re-authorings are spent — the read-node rewrite cards it
    const spent: GoalRow = { ...row, id: 'AB-SPENT', status: 'verified', goal: 'old text without a contract', reauthors: policy.autopsy.reauthorMax!, cls: undefined, summary: undefined };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [row.id]: row, [spent.id]: spent }, batches: {}, pregates: {} }));
    const board = [{ id: 'AB-ROW', title: 't', status: 'yellow', priority: 'P0', doneCriterion: 'd', owner: 'TC', dispatchKind: 'code', contract: B }];
    const ports = { boards: () => ['0.4.13'], throughput: () => ({ lands: 9, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
      comebackInstallAt: () => '2026-12-12T04:30:00Z', boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }),
      brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'test' }), launch: () => ({ ok: false, detail: 'no host' }),
      readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'test' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-12T05:00:00Z'), policy, ports, runId: 'reauthor-ab' };
    await nodeRead(d); nodeRoute(d); await nodeWrite(d); nodeVerify(d);
    const l = readLedger(d);
    const kept = contractFromDocument(l.goals['AB-ROW']!.goal ?? '');
    expect(l.goals['AB-ROW']!.status).toBe('verified');
    expect('value' in kept ? kept.value.core[0]!.claim : kept.error).toBe(A.core[0]!.claim);
    expect(A.core[0]!.claim).not.toBe(B.core[0]!.claim);
    expect([l.goals['AB-SPENT']!.status, l.goals['AB-SPENT']!.goal]).toEqual(['card', 'old text without a contract']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scene fleet/CONDUCTOR-SKIP-CONTRACTLESS-CELLS: skipped board cells spend no slots and repair uses its template', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-skip-contractless-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await skipContractlessCells[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('PREGATE_PR_NOT_OPEN state=MERGED closes as done, never requeues (#42746)', async () => {
  const policy = loadFleetConductorPolicy();
  const line = 'PREGATE_PR_NOT_OPEN pr=42746 state=MERGED';
  expect(policy.pregate.notOpen.exec(line)?.[1]).toBe('MERGED');
  expect(policy.pregate.doneStates).toContain('MERGED');
  expect(policy.pregate.requeueExits).toContain(3);
  expect(pregateVerdict(3, line, policy).verdict).toBe('merged');
  expect(pregateVerdict(3, 'PREGATE_PR_NOT_OPEN pr=42747 state=CLOSED', policy).verdict).toBe('closed');
  const root = mkdtempSync(join(tmpdir(), 'fleet-pregate-merged-'));
  try {
    const events: Array<{ ok: boolean; reason: string }> = [];
    const ctx = { universeRoot: root, scenarioId: 'FLEET-PREGATE-MERGED-IS-DONE', recorder: { step: () => undefined, event: (_k: string, v: unknown) => { events.push(v as { ok: boolean; reason: string }); } } } as unknown as SimWorldScenarioContext;
    const out = await mergedDoneScene[0]!.run(ctx);
    expect(events.filter(e => !e.ok).map(e => e.reason)).toEqual([]);
    expect(out).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const harvestPolicy = parseHarvestRoutePolicy(Bun.YAML.parse(
  readFileSync(join(import.meta.dir, '../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8'),
));

test('harvest route counts only landings of picks in the same window', () => {
  const dir = conductorTestDir('harvest-window-');
  try {
    const paths = harvestPaths(dir, harvestPolicy);
    const now = Date.now();
    const rows = ['ready', 'landed', 'ready'].map((event, i) => ({
      event, pr: i === 2 ? 2 : 1, harvester: 'fleet', at: new Date(i ? now : now - 3_600_001),
    }));
    for (const row of rows) appendHarvestRow(paths, row);
    expect(harvestKpiLine(dir, now, 1)).toContain('fleet picked=1 landing=0%');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('harvest route does not credit an old ready to a newer envelope', () => {
  const dir = conductorTestDir('harvest-loss-');
  try {
    const paths = harvestPaths(dir, harvestPolicy);
    const now = Date.now();
    const at = new Date(now - harvestPolicy.fleetTtlMin * 60_000);
    const rows = ['ready', 'envelope'].map((event, head) => ({ event, head: String(head), pr: 1, harvester: 'fleet', at }));
    for (const row of rows) appendHarvestRow(paths, row);
    expect(harvestKpiLine(dir, now, 1)).toContain('loss=1');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('harvest route protects successor ownership and head attribution', async () => {
  expect(await harvestProof(tmpdir())).toEqual({ preserved: true, rate: 0, lost: 1, unstamped: true });
});

test('harvest route shell lease excludes fleet and duplicate landings count once', () => {
  const dir = conductorTestDir('harvest-door-');
  try {
    const args = ['--state', dir, '--pr', '1', '--head', 'a'.repeat(40)];
    const shell = [...args, '--by', 'shell'];
    const now = Date.now();
    expect(runDoor(['claim', ...shell], now).out).toMatchObject({ granted: true });
    expect(runDoor(['claim', ...args, '--by', 'fleet'], now).out).toMatchObject({ granted: false, owner: 'shell' });
    for (const event of ['ready', 'landed', 'landed']) {
      expect(runDoor(['row', ...shell, '--event', event], now).code).toBe(0);
    }
    expect(runDoor(['kpi', '--state', dir], now).out).toMatchObject({ shell: { picked: 1, landed: 1, landRate: 1 } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('mission landing proof keeps merge-only work pending when main has the ordinary patch', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-postland-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await postlandScene[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('BODY-ENVIRONMENT-ERROR-R2: nodeReport excludes environment errors from goals_to_pr_ratio and top_drops', () => {
  const dir = conductorTestDir('env-yield-');
  try {
    const policy = loadFleetConductorPolicy();
    const start = '2026-12-22T03:00:00.000Z';
    const now = new Date(Date.parse(start) + 10 * 60_000);
    const goal = (id: string, batch: string): GoalRow => ({
      id, title: id, version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0',
      done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at: start, triedHosts: [], batch,
    });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      pregates: {},
      goals: { e1: goal('e1', 'all-env'), e2: goal('e2', 'mixed'), r1: goal('r1', 'mixed') },
      batches: {
        'all-env': { id: 'all-env', host: 'pad-1', goals: ['e1'], at: start, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' },
        mixed: { id: 'mixed', host: 'pad-2', goals: ['e2', 'r1'], at: start, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' },
      },
    }));
    const replies: Record<string, string> = {
      'all-env': JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'e1', state: 'refused', summary: ENVIRONMENT_REFUSAL }] }),
      mixed: JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
        { id: 'e2', state: 'refused', summary: ENVIRONMENT_REFUSAL },
        { id: 'r1', state: 'failed', summary: 'tests are red', measurement: { minutes: 5 } },
      ] }),
    };
    const ports = { mail: () => true, readBatch: (_host: string, id: string) => replies[id]! } as unknown as ConductorPorts;
    nodeHarvest({ dir, now, runId: 'r-harvest', policy, ports });
    nodeReport({ dir, now, runId: 'r-report', policy });
    const tick = JSON.parse(readFileSync(join(dir, 'last-tick.json'), 'utf8')) as {
      kpi: { runs: number; goals_to_pr_ratio: number | null };
      top_drops: Array<{ cls: string; n: number }>;
    };
    expect(tick.kpi.runs).toBe(1);
    expect(tick.kpi.goals_to_pr_ratio).toBe(0);
    expect(tick.top_drops.some(d => d.cls === 'environment')).toBe(false);
    expect(tick.top_drops).toEqual([{ cls: 'unclassified', n: 1 }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('BODY-ENVIRONMENT-ERROR-R2: repeated refused launches record environment outcomes and open the breaker', () => {
  const dir = conductorTestDir('env-refusal-');
  try {
    const policy = loadFleetConductorPolicy();
    const start = '2026-12-22T03:00:00.000Z';
    const goal = (id: string): GoalRow => ({
      id, title: id, version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0',
      done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: start, triedHosts: [],
      goal: `Synthetic ${id}`, isolationTags: ['verb:make'],
    });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      pregates: {}, batches: {},
      goals: { g1: goal('g1'), g2: goal('g2'), g3: goal('g3') },
    }));
    let launchCalls = 0;
    const ports = {
      hosts: () => ['pad-1'],
      batchHost: () => null,
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => { launchCalls++; return { ok: false, notStarted: true, detail: ENVIRONMENT_REFUSAL }; },
      mergedOnMain: () => false,
    } as unknown as ConductorPorts;
    const first = nodePlace({ dir, now: new Date(Date.parse(start) + 60_000), runId: 'r-1', policy, ports });
    expect(first.outcome).toBe('refused');
    expect(launchCalls).toBe(1);
    const ledger = readLedger({ dir });
    const refused = Object.values(ledger.batches);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.state).toBe('refused');
    expect(refused[0]!.outcomes?.every(o => o.class === 'environment')).toBe(true);
    const second = nodePlace({ dir, now: new Date(Date.parse(start) + 120_000), runId: 'r-2', policy, ports });
    expect(launchCalls).toBe(1);
    expect((second.holds as Array<{ code: string }> | undefined)?.some(h => h.code === 'body-environment')).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('BODY-ENVIRONMENT-ERROR-R2: mission startup failure caused by environment guard is classified as environment', () => {
  const dir = conductorTestDir('env-mission-');
  try {
    const policy = loadFleetConductorPolicy();
    const start = '2026-12-22T03:00:00.000Z';
    const now = new Date(Date.parse(start) + 60_000);
    const summary = missionStartupFailure(`failed\n${ENVIRONMENT_REFUSAL}`)!;
    expect(summary).toBe(`mission startup failed before receipt: ${ENVIRONMENT_REFUSAL}`);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      pregates: {},
      goals: { m1: { id: 'm1', title: 'm1', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at: start, triedHosts: [], batch: 'bm1' } },
      batches: { bm1: { id: 'bm1', host: 'pad-1', goals: ['m1'], at: start, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local' } },
    }));
    const ports = {
      mail: () => true,
      readMission: () => ({ status: 'failed' as const, summary }),
    } as unknown as ConductorPorts;
    nodeHarvest({ dir, now, runId: 'r-m', policy, ports });
    const l = readLedger({ dir });
    expect(l.goals.m1!.status).toBe('verified');
    expect(l.goals.m1!.cls).toBe('environment');
    expect(l.goals.m1!.attempts).toBe(0);
    expect(l.batches.bm1!.state).toBe('refused');
    expect(l.batches.bm1!.outcomes?.map(o => o.class)).toEqual(['environment']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('AUTOPSY-QUOTA-AUTH-CLASSES: quota/auth/turn failures retry off host & brain, already-on-main closes as next, nothing-to-ship retries', () => {
  const dir = conductorTestDir('autopsy-quota-auth-');
  try {
    const policy = loadFleetConductorPolicy();
    const start = '2026-12-25T05:00:00.000Z';
    const now = new Date('2026-12-25T05:05:00.000Z');

    expect(classifyEnvelope('brain relay payer-at-cap', policy)).toEqual({ cls: 'brain-quota-exhausted', action: 'retry', organ: null, avoidHost: true });
    expect(classifyEnvelope('tried agy:payer-at-cap codex:payer-at-cap claude:payer-at-cap', policy)).toEqual({ cls: 'brain-quota-exhausted', action: 'retry', organ: null, avoidHost: true });
    expect(classifyEnvelope("incomplete blocked · subagent incomplete or aborted: You've hit your usage limit · turns 2", policy)).toEqual({ cls: 'brain-quota-exhausted', action: 'retry', organ: null, avoidHost: true });
    expect(classifyEnvelope('codex token refresh 400', policy)).toEqual({ cls: 'brain-auth-refused', action: 'retry', organ: null, avoidHost: true });
    expect(classifyEnvelope('codex turn failed (400)', policy)).toEqual({ cls: 'brain-turn-failed', action: 'retry', organ: null, avoidHost: true });
    expect(classifyEnvelope('already-on-main: abc1234 · src/foo.ts:10', policy)).toEqual({ cls: 'already-on-main', action: 'next', organ: null });
    expect(classifyEnvelope('HQ relay mission: nothing to ship', policy)).toEqual({ cls: 'relay-nothing-to-ship', action: 'retry', organ: null, onMain: 'judge' });

    const base = { version: '0.4.28', kind: 'implement', world: 'ops', priority: 'P1', done: 'd', route: 'goal' as const, why: '', attempts: 0, at: start, triedHosts: [] as string[], goal: 'Task: work\n\n## CONTRACT\n{}' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      pregates: {},
      batches: {
        b1: { id: 'b1', host: 'spot-1', goals: ['G-CAP', 'G-LIMIT', 'G-REFRESH', 'G-TURN', 'G-MAIN', 'G-NTS'], at: start, state: 'harvested', account: 'acct-1', brain: { route: 'codex', payer: 'codex', account: 'acct-1' } },
      },
      goals: {
        'G-CAP': { ...base, id: 'G-CAP', title: 'cap', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'brain relay payer-at-cap' },
        'G-LIMIT': { ...base, id: 'G-LIMIT', title: 'limit', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'codex answered a usage limit' },
        'G-REFRESH': { ...base, id: 'G-REFRESH', title: 'refresh', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'codex token refresh 400' },
        'G-TURN': { ...base, id: 'G-TURN', title: 'turn', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'codex turn failed (400)' },
        'G-MAIN': { ...base, id: 'G-MAIN', title: 'main', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'already-on-main: deadbeef1234' },
        'G-NTS': { ...base, id: 'G-NTS', title: 'nts', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'HQ relay mission: nothing to ship' },
        'G-OLD-CARD': { ...base, id: 'G-OLD-CARD', title: 'old-main', status: 'carded', cls: 'already-on-main', summary: 'already-on-main: deadbeef1234' },
      },
    }));

    const ports = { mail: () => true, mainSubjectsRead: () => [] } as unknown as ConductorPorts;
    nodeAutopsy({ dir, now, runId: 'r-autopsy', policy, ports });
    nodeRoute({ dir, now, runId: 'r-route', policy, ports });
    const goals = readLedger({ dir }).goals;

    for (const [id, cls] of [['G-CAP', 'brain-quota-exhausted'], ['G-LIMIT', 'brain-quota-exhausted'], ['G-REFRESH', 'brain-auth-refused'], ['G-TURN', 'brain-turn-failed']] as const) {
      expect(goals[id]).toMatchObject({ status: 'verified', cls, attempts: 1, triedHosts: ['spot-1'], triedBrains: ['codex:acct-1'] });
    }
    expect(goals['G-MAIN']).toMatchObject({ status: 'failed', cls: 'already-on-main' });
    expect(goals['G-OLD-CARD']).toMatchObject({ status: 'failed', cls: 'already-on-main' });
    expect(goals['G-NTS']).toMatchObject({ status: 'verified', cls: 'relay-nothing-to-ship', attempts: 1 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PREGATE-ROW-CELL-FROM-GOAL: queuePregate falls back to goal id and world when CHILD_RESULT lacks cell or world and records evidence on pass/merge', async () => {
  const dir = conductorTestDir('fleet-pregate-cell-fallback-');
  try {
    const res = await runPregateRowCellFromGoal(dir);
    expect(res.ok).toBe(true);
    expect(res.cells['49101']).toEqual({ cell: 'CELL-FALLBACK', world: 'ops' });
    expect(res.cells['49102']).toEqual({ cell: 'CELL-MERGED', world: 'ops' });
    expect(res.cells['49103']).toEqual({ cell: 'LAND-REPAIR-49103', world: 'ops' });
    expect(res.cells['49104']).toEqual({ cell: 'EXPLICIT-SCENE', world: 'supervisors' });
    expect(res.passHandled).toContainEqual({ pr: 49101, evidence: true });
    expect(res.mergedDone).toContainEqual({ pr: 49102, cell: 'CELL-MERGED', evidence: true });
    expect(res.boardSets.map(([c]) => c)).toEqual(['CELL-FALLBACK', 'CELL-MERGED', 'LAND-REPAIR-49103']);
    expect(res.boardSets.some(([c]) => c === 'ORIG-CELL')).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('FAILURE-CLOSE-WAITS-FOR-CONDUCTOR: graph import hunk stays conflict-free and the conductor module loads', async () => {
  const source = readFileSync(new URL('./graph-nodes.ts', import.meta.url), 'utf8');
  expect(source).not.toContain('<<<<<<<');
  expect(source).not.toContain('=======');
  expect(source).not.toContain('>>>>>>>');
  expect(source).toContain("import { goalQueueState, takeGoalQueue } from './goal-queue.js';");
  expect(source).toContain("import { takeCloseQueue } from './close-queue.js';");
  const graph = await import('./graph-nodes.js');
  expect(typeof graph.takeQueuedGoals).toBe('function');
});

test('FAILURE-CLOSE-WAITS-FOR-CONDUCTOR: failure inbox loads with both recovery and close queue imports', async () => {
  const source = readFileSync(new URL('../failure-inbox/index.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/^(?:<<<<<<<|=======|>>>>>>>)/m);
  expect(source).toContain("import { reapRecoveryGoals, LedgerBusyError } from './recovery-goals.js';");
  expect(source).toContain("import { closeQueueFiles, queueCloseRequest, takeCloseQueue, type CloseRequest } from '../fleet-conductor/close-queue.js';");
  const inbox = await import('../failure-inbox/index.js');
  expect(typeof inbox.closeFailure).toBe('function');
  expect(typeof inbox.applyPendingClose).toBe('function');
});

test('conductor drains goal writes and verified close requests together, then drains nothing on retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'close-and-goal-'));
  try {
    const now = Date.now();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(dir, { recursive: true });
    const id = recordFailure('test failed', { kind: 'test', ref: 'test/example.test.ts > case one' }, root, now);
    const receipt = join(root, 'receipt.json');
    writeFileSync(receipt, JSON.stringify({ file: 'test/example.test.ts', host: 'host-a', main: '1111111111111111111111111111111111111111', cases: { 'case one': 'pass' } }));
    const lock = join(dir, 'conductor.lock');
    writeFileSync(lock, JSON.stringify({ run: 'held', at: new Date(now).toISOString() }));
    const git = (() => ({ status: 0, stdout: '', stderr: '' })) satisfies NonNullable<NonNullable<Parameters<typeof closeFailure>[4]>['git']>;
    const pending = await closeFailure(id, 'test green ' + receipt, root, now, { git });
    expect(pending.closed).toBeUndefined();
    queueGoalWrite(dir, { op: 'retire', id: 'separate-goal', at: new Date(now).toISOString(), why: 'fixture', summary: 'retired' });
    const ledger = readLedger({ dir });
    ledger.goals['separate-goal'] = { id: 'separate-goal', status: 'verified', why: 'fixture' } as GoalRow;
    const deps = { dir, now: new Date(now + 1000), policy: loadFleetConductorPolicy(), runId: 'next' } as ConductorDeps;
    expect(takeQueuedGoals(deps, ledger).taken).toEqual(['separate-goal']);
    expect(ledger.goals['separate-goal']?.status).toBe('done');
    expect(failures(root).find(row => row.id === id)?.status).toBe('closed');
    expect(goalQueueFiles(dir)).toBe(0);
    expect(closeQueueFiles(dir)).toBe(0);
    expect(takeQueuedGoals(deps, ledger).taken).toEqual([]);
    expect(failures(root).filter(row => row.id === id)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('verified test closure waits for a busy conductor without accepting a missing receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'close-verified-'));
  try {
    const now = Date.now();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(dir, { recursive: true });
    const id = recordFailure('test failed', { kind: 'test', ref: 'test/example.test.ts > case one' }, root, now);
    const lock = join(dir, 'conductor.lock');
    writeFileSync(lock, JSON.stringify({ run: 'held', at: new Date(now).toISOString() }));
    await expect(closeFailure(id, 'test green ' + join(root, 'missing'), root, now)).rejects.toThrow('Unreadable test receipt');
    expect(closeQueueFiles(dir)).toBe(0);
    const receipt = join(root, 'receipt.json');
    writeFileSync(receipt, JSON.stringify({ file: 'test/example.test.ts', host: 'host-a', main: '1111111111111111111111111111111111111111', cases: { 'case one': 'pass' } }));
    const git = (() => ({ status: 0, stdout: '', stderr: '' })) satisfies NonNullable<NonNullable<Parameters<typeof closeFailure>[4]>['git']>;
    const pending = await closeFailure(id, 'test green ' + receipt, root, now, { git });
    expect(pending.closed).toBeUndefined();
    expect(pending.pendingProof).toBe('test green ' + receipt);
    expect(closeQueueFiles(dir)).toBe(1);
    rmSync(lock);
    nodeHarvest({ dir, now: new Date(now + 1000), policy: loadFleetConductorPolicy(), runId: 'next', ports: { hosts: () => [], mainSubjects: () => [] } as unknown as ConductorPorts });
    expect(failures(root).find(row => row.id === id)?.status).toBe('closed');
    expect(closeQueueFiles(dir)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('bulk close reports waiting when a verified close is queued behind the conductor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bulk-close-busy-'));
  try {
    const now = Date.now();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(dir, { recursive: true });
    const id = recordFailure('test failed', { kind: 'test', ref: 'test/example.test.ts > case one' }, root, now);
    const receipt = join(root, 'receipt.json');
    writeFileSync(receipt, JSON.stringify({ file: 'test/example.test.ts', host: 'host-a', main: '1111111111111111111111111111111111111111', cases: { 'case one': 'pass' } }));
    const git = (() => ({ status: 0, stdout: '', stderr: '' })) satisfies NonNullable<NonNullable<Parameters<typeof closeFailure>[4]>['git']>;
    const lock = join(dir, 'conductor.lock');
    writeFileSync(lock, JSON.stringify({ run: 'held', at: new Date(now).toISOString() }));
    const result = await bulkCloseFailures([id], 'test green ' + receipt, false, root, now, { git });
    expect(result[0]?.status).toBe('waiting');
    expect(failures(root).find(row => row.id === id)?.closed).toBeUndefined();
    expect(closeQueueFiles(dir)).toBe(1);
    rmSync(lock);
    nodeHarvest({ dir, now: new Date(now + 1000), policy: loadFleetConductorPolicy(), runId: 'next', ports: { hosts: () => [], mainSubjects: () => [] } as unknown as ConductorPorts });
    expect(failures(root).find(row => row.id === id)?.status).toBe('closed');
    expect(closeQueueFiles(dir)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('merged main types scene runs both type checks and the close queue scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'merged-main-types-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { step: () => undefined, event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await mainTypesScene[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContain('main-types.863382599387.typecheck-clean');
    expect(events).toContain('main-types.863382599387.runtime-pass');
    expect(events).toContain('fixture-typecheck');
    expect(events).toContain('u1.deduped');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('failure close waits scene exercises the real conductor queue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'close-wait-scene-'));
  try {
    const ctx = { universeRoot: root, recorder: { step: () => undefined, event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await closeWaitScene[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('DSP-KPI-PICKABLE-HONEST: snapshot-read-route reassigns a CLOSED goal without losing the next tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-closed-pr-recheck-'));
  try {
    const ctx = { universeRoot: root, recorder: { step: () => undefined, event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await closedPrRecheckScene[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('nodeHarvest records fleet outcome once across replay after a cut', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-fleet-outcome-'));
  try {
    const now = Date.parse('2026-12-27T12:00:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      goals: {},
      pregates: {},
      batches: {
        b1: {
          id: 'b1',
          host: 'host-a',
          goals: ['G1'],
          at: new Date(now - 5_000).toISOString(),
          finishedAt: new Date(now - 1_000).toISOString(),
          state: 'harvested',
          account: null,
          executionPath: 'mission',
          hostClass: 'spot',
          outcomes: [{ goal: 'G1', class: 'blocked', reason: 'other\nnetwork timeout on the last line', cause: 'net-timeout', failureClass: 'S7', body: 'child-harness', wallMin: 12 }],
        },
      },
    }));
    const deps: ConductorDeps = {
      dir,
      now: new Date(now),
      policy: loadFleetConductorPolicy(),
      runId: 'harvest-replay',
      ports: { hosts: () => [], mainSubjects: () => [] } as unknown as ConductorPorts,
    };
    nodeHarvest(deps);
    nodeHarvest(deps);
    const rows = failures(root);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.count).toBe(1);
    expect(rows[0]?.fleetSources).toEqual([JSON.stringify(['b1', 'G1'])]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('FLEET-UNFINISHED-CHECK-ASKED-AGAIN: unfinished checks ask again once per head and MAIN_MERGE_CONFLICT uses clash-repair cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-unfinished-check-'));
  try {
    const ctx = { universeRoot: root, recorder: { step: () => undefined, event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await unfinishedCheckScene[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shared writers stay in one ordered grid while independent work remains distributable', () => {
  expect(sharedWriterGrids([
    { id: 'WRITER-A', files: ['src/shared.ts'] },
    { id: 'WRITER-B', files: ['src/shared.ts'] },
    { id: 'INDEPENDENT', files: ['src/independent.ts'] },
  ])).toEqual([
    { grid: 'grid:WRITER-A', goals: ['WRITER-A', 'WRITER-B'], files: ['src/shared.ts'], serial: true },
    { grid: 'grid:INDEPENDENT', goals: ['INDEPENDENT'], files: ['src/independent.ts'], serial: false },
  ]);
});
