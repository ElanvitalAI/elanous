import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import { BrainDoor, type DoorFacts, type DoorIo } from '../../../kit/brain-door/index.js';
import { accountPinFor, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor, type MissionBodies } from '../../../kit/fleet-conductor/mission-brain.js';
import { gatewayMission } from '../../../kit/fleet-conductor/spot-repair.js';
import type { MissionLaunch } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FAILED-GOAL-NEXT-BRAIN';
export const BACKENDS = [{ id: 'agy', provider: 'agy' }, { id: 'claude', provider: 'claude' }];

export function makeDoor(root: string, nowMs: number, endMs: number): BrainDoor {
  const ledger = join(root, 'door.jsonl');
  const row = (provider: string, account: string, usedPercent: number) => ({ provider, account, usedPercent, resetsAt: endMs, observedAtMs: nowMs, status: 'ok' });
  const facts: Omit<DoorFacts, 'book'> = {
    curvePolicy: null,
    defaultCapPct: 95,
    caps: { 'codex:default': 100, 'codex:team': 100, 'codex:third': 100, 'grok:default': 80 },
    usage: [
      row('codex', 'default', 5), row('codex', 'team', 100), row('codex', 'third', 100),
      row('agy', 'Gemini Models', 8), row('agy', 'Claude and GPT models', 100),
      row('claude', 'all models', 37), row('grok', 'default', 80),
    ],
    pace: {
      'agy:Gemini Models': { state: 'even', endMs, ratio: 0.4 },
      'claude:all models': { state: 'even', endMs, ratio: 0.9 },
    },
  };
  const io: DoorIo = { ledgerPath: ledger, now: () => nowMs, buildFacts: () => ({ ...facts, routerUses: {}, routerRoutes: {} }), gradeSteps: () => [], append: f => { recordBrainObservation(f, ledger); } };
  const door = new BrainDoor(io);
  for (const p of ['agy', 'claude']) door.signin('hq', p, true, 'sim');
  return door;
}

type MissionResult = ReturnType<NonNullable<ConductorPorts['readMission']>>;

function runConductorWorld(
  root: string,
  hosts: readonly string[],
  probe: MissionBodies['probe'],
  goalId: string,
  missionOutcome: MissionResult,
  capsule = false,
  receiptBrain?: string,
  ship = false,
  gateway = false,
  notice = false,
): { firstBrain: string; secondBrain: string; triedBrains: string[] | undefined; triedHosts: string[]; statusAfterSecondPlace: string; brainWait: unknown } {
  const policy = loadFleetConductorPolicy();
  const now = new Date('2026-12-22T01:30:00Z');
  const endMs = Date.parse('2026-12-26T21:58:00Z');
  const dir = join(root, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  const door = makeDoor(root, now.getTime(), endMs);
  const goal: GoalRow = {
    id: goalId, title: goalId, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0',
    route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: 'Edit.',
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goalId]: goal }, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { implement: capsule ? 'capsule' : 'mission' }, spot: { implement: 'mission' } }, limited: {} }));

  const launchedMissions: string[] = [];
  const launchedCapsules: string[] = [];
  const never = () => { throw new Error('unexpected port'); };
  let mission: MissionResult = { status: 'running', id: 'sim-mission' };
  let batchOut: string | null = null;
  const noRelay: MissionBodies['relay'] = () => ({ why: 'no relay in sim' });

  const ports: ConductorPorts = {
    boards: never, throughput: never, boardList: never, boardSet: never, brain: never, pregateStart: never, pregatePoll: never,
    prView: () => null, prReady: never, mail: () => true,
    hosts: () => [...hosts],
    gateway: () => gateway,
    readBatch: () => batchOut,
    shipToHq: () => ({ ok: false, detail: "nothing to ship: no commit" }),
    launch: (_h, _b, _g, env) => { launchedCapsules.push(env.ELANOUS_LLM_MODEL ?? env.ELANOUS_LLM_PROVIDER ?? ''); return { ok: true, detail: 'launched' }; },
    accountPin: (host, spread) => accountPinFor(false, policy.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
      missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe, relay: noRelay }, { host, native: true, relay: false, capsule: true, ...(spread?.busy.length ? { avoid: spread.busy } : {}) })),
    missionAvailable: () => ({ door: 'native', why: 'sim' }),
    relayDoor: () => ({ door: 'none', why: 'sim' }),
    missionBrain: (ask, relay) => missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe, relay }, ask),
    readMission: () => mission,
    launchMission: (host, batch, text, launch: MissionLaunch) => {
      const backend = 'backend' in launch ? launch.backend : undefined;
      if (gateway) {
        const job = gatewayMission(batch, root, host, 'head', policy.yield.missionDeadlineMin * 60_000, {}, text, backend);
        assert.equal(job.steps[0]?.model, `hq:${backend}`);
      }
      launchedMissions.push(backend ?? launch.agent); return { ok: true, id: 'sim-mission' };
    },
  };
  const d: ConductorDeps = { now, dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, forcedCapsule: false, missionRelay: true } }, ports, runId: 'sim-run' };

  const place1 = nodePlace(d);
  assert.equal(place1.outcome, 'placed', JSON.stringify(place1));
  const firstBrain = capsule ? launchedCapsules[0]! : launchedMissions[0]!;

  // Unreachable read must not be treated as fine/done.
  if (!capsule && !gateway) {
    mission = { unreachable: 'ssh timeout' };
    nodeHarvest(d);
    assert.equal(readLedger(d).goals[goalId]!.status, 'placed');
  }

  mission = missionOutcome;
  if (receiptBrain && !notice) {
    const ledger = readLedger(d);
    const original = ledger.goals[goalId]!;
    ledger.goals[`${goalId}-peer`] = { ...original, id: `${goalId}-peer` };
    ledger.batches[original.batch!]!.goals.push(`${goalId}-peer`);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  }
  batchOut = typeof missionOutcome === 'object' && 'summary' in missionOutcome
    ? JSON.stringify({ slots: 1, envelopes: [{ id: goalId, state: missionOutcome.status, summary: missionOutcome.summary, ...(ship ? { body: 'subagent' } : {}), ...(receiptBrain ? { selectedBrain: { name: receiptBrain } } : {}) },
      ...(receiptBrain && !notice ? [{ id: `${goalId}-peer`, state: 'failed', summary: 'repair: no commit reached', selectedBrain: { name: 'gemini-acp-medium' } }] : [])] })
    : null;
  const harvest = nodeHarvest(d, notice ? hosts[0] : undefined);
  if (receiptBrain && !notice) assert.deepEqual(new Set(harvest.failures as string[]), new Set([goalId, `${goalId}-peer`]));
  assert.equal(readLedger(d).goals[goalId]!.status, 'autopsy'); // durable before processing
  nodeAutopsy(d);
  const once = readLedger(d);
  nodeAutopsy({ ...d }); // a fresh conductor tick after the durable result
  const restarted = readLedger(d);
  assert.deepEqual(restarted.goals[goalId]!.triedBrains, once.goals[goalId]!.triedBrains);
  if (receiptBrain && !notice) {
    assert.deepEqual(restarted.goals[`${goalId}-peer`]!.triedBrains, ['agy']);
    delete restarted.goals[`${goalId}-peer`];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(restarted));
  }

  const afterAutopsy = readLedger(d).goals[goalId]!;
  mission = { status: 'running', id: 'sim-mission' };
  const next = { ...d, now: new Date(now.getTime() + 60_000) };
  const place2 = nodePlace(next);
  assert.equal(place2.outcome, 'placed', JSON.stringify(place2));
  const afterSecondPlace = readLedger(d).goals[goalId]!;
  const secondBrain = capsule ? launchedCapsules[1]! : launchedMissions[1]!;

  return {
    firstBrain,
    secondBrain,
    triedBrains: afterAutopsy.triedBrains,
    triedHosts: afterAutopsy.triedHosts,
    statusAfterSecondPlace: afterSecondPlace.status,
    brainWait: afterSecondPlace.brainWait,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Failed goal avoids its failed brain when another is available, falls back when none is, and ignores server faults',
  async run(ctx) {
    const pack = new URL(`../../worlds/packs/supervisors/${id}.yaml`, import.meta.url);
    const { fixture } = Bun.YAML.parse(readFileSync(pack, 'utf8')) as { fixture: { hosts: [string, string] } };
    const [hostA, hostB] = fixture.hosts;
    mkdirSync(ctx.universeRoot, { recursive: true });
    const baseRoot = mkdtempSync(join(ctx.universeRoot, 'failed-goal-next-brain-'));

    // 1. Brain A ends without a commit -> next batch launches on Brain B.
    const s1 = runConductorWorld(
      join(baseRoot, 's1'), [hostA], () => null,
      'G-NO-COMMIT', { status: 'done', id: 'sim-mission', summary: 'HQ relay mission: nothing to ship' },
    );
    assert.equal(s1.firstBrain, 'agy');
    assert.deepEqual(s1.triedBrains, ['agy']);
    assert.equal(s1.secondBrain, 'claude');
    assert.equal(s1.statusAfterSecondPlace, 'placed');

    // 2. Brain B is unavailable -> goal does not wait; next batch launches on Brain A.
    const s2 = runConductorWorld(
      join(baseRoot, 's2'), [hostA], (_h, agent) => agent === 'claude' ? 'binary not installed' : null,
      'G-NO-OTHER', { status: 'done', id: 'sim-mission', summary: 'HQ relay mission: nothing to ship' },
    );
    assert.equal(s2.firstBrain, 'agy');
    assert.deepEqual(s2.triedBrains, ['agy']);
    assert.equal(s2.secondBrain, 'agy');
    assert.equal(s2.statusAfterSecondPlace, 'placed');
    assert.equal(s2.brainWait, undefined);

    // 3. Server/host fault (ENOSPC) -> triedBrains is not recorded; next batch on another host still uses Brain A.
    const s3 = runConductorWorld(
      join(baseRoot, 's3'), [hostA, hostB], () => null,
      'G-SERVER-FAULT', { status: 'failed', id: 'sim-mission', summary: 'ENOSPC: no space left on device' },
    );
    assert.equal(s3.firstBrain, 'agy');
    assert.equal(s3.triedBrains, undefined);
    assert.deepEqual(s3.triedHosts, [hostA]);
    assert.equal(s3.secondBrain, 'agy');
    assert.equal(s3.statusAfterSecondPlace, 'placed');

    // 4. Capsule path: Brain A ends without a commit -> next capsule batch avoids Brain A and uses Brain B.
    const s4 = runConductorWorld(
      join(baseRoot, 's4'), [hostA], () => null,
      'G-CAPSULE-NO-COMMIT', { status: 'failed', id: 'sim-mission', summary: 'repair: no commit reached' },
      true, 'claude-acp',
    );
    assert.notEqual(s4.firstBrain, '');
    assert.deepEqual(s4.triedBrains, ['claude']);
    assert.equal(s4.secondBrain, s4.firstBrain);
    assert.equal(s4.statusAfterSecondPlace, 'placed');

    // A branch receipt reaches HQ, which finds that it has no new commit.
    const s5 = runConductorWorld(join(baseRoot, 's5'), [hostA], () => null, 'G-SHIP-EMPTY',
      { status: 'done', id: 'sim-mission', summary: 'CAPSULE_SHIP G-SHIP-EMPTY branch=fixture/work' }, true, undefined, true);
    assert.deepEqual(s5.triedBrains, ['agy']);
    assert.notEqual(s5.secondBrain, s5.firstBrain);

    const s6 = runConductorWorld(join(baseRoot, 's6'), [hostA], () => null, 'G-GATEWAY',
      { status: 'failed', id: 'sim-mission', summary: 'repair: no commit reached' }, false, undefined, false, true);
    assert.equal(s6.firstBrain, 'agy');
    assert.deepEqual(s6.triedBrains, ['agy']);
    assert.equal(s6.secondBrain, 'claude');
    const s7 = runConductorWorld(join(baseRoot, 's7'), [hostA], () => null, 'G-NOTICE-SHIP',
      { status: 'done', id: 'sim-mission', summary: 'CAPSULE_SHIP G-NOTICE-SHIP branch=fixture/work' }, true, 'claude-acp', true, false, true);
    assert.deepEqual(s7.triedBrains, ['claude']);
    assert.equal(s7.secondBrain, s7.firstBrain);
    ctx.recorder.event('failed-goal-next-brain', { s1, s2, s3, s4, s5, s6, s7 });
    return { ok: true };
  },
}];
