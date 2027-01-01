// FAIL-STRUCT-AE9003F6EB741A1D8CA3-94 — SUPPLY roster depth and idle placement constraints hold without false supply-refill breaches
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import {
  loadFleetConductorPolicy, runConductorNode, type ConductorDeps, type ConductorPorts,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import { home, json, observeFleet } from '../../../kit/supply-refill/depth.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const VERSION = '0.4.24';

function makeBoard(count: number): BoardItem[] {
  return Array.from({ length: count }, (_, i) => {
    const id = `CELL-${i + 1}`;
    return {
      id,
      title: `Implement ${id}`,
      priority: 'P0',
      status: 'yellow',
      doneCriterion: `${id} verified`,
      contract: simCellContract(id),
    };
  });
}

function makeVerifiedGoals(count: number, policy: ReturnType<typeof loadFleetConductorPolicy>, at: string) {
  const goals: Record<string, unknown> = {};
  for (let i = 1; i <= count; i++) {
    const id = `VER-${i}`;
    const contract = simCellContract(id);
    const cand = {
      id, version: VERSION, priority: 'P0', title: `Verified ${id}`,
      done: `${id} verified`, kind: 'implement', world: 'ops', contract,
    };
    goals[id] = {
      ...cand,
      isolationLevel: 'L3',
      route: 'goal',
      why: 'goal',
      status: 'verified',
      attempts: 0,
      at,
      triedHosts: [],
      goal: writeGoal(cand, `Implement ${id} to its done-when.`, policy),
    };
  }
  return goals;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-AE9003F6EB741A1D8CA3-94',
    title: 'SUPPLY roster depth and idle placement constraints hold without false supply-refill breaches',
    async run(ctx) {
      const policy = loadFleetConductorPolicy();
      const baseTime = Date.parse('2026-12-22T00:00:00.000Z');
      const at = (min: number) => new Date(baseTime + min * 60_000);

      // Case A: Original 0.4.24 trigger — roster depth >= 40, verified goals queued, stage-cap holds placement at 0.
      // Before the fix: observeFleet marked idle=true for >20m and filed «SUPPLY roster depth or idle placement breach»,
      // while nodePlace marked verified goals stuck so nodeRead reported waiting 0 goals.
      const rootA = join(ctx.universeRoot, 'case-a');
      const dirA = join(rootA, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirA, { recursive: true });
      const placedIds = Array.from({ length: 6 }, (_, i) => `RUN-${i + 1}`);
      const initialGoals: Record<string, unknown> = {
        ...makeVerifiedGoals(8, policy, at(0).toISOString()),
        ...Object.fromEntries(placedIds.map(id => [id, {
          id, version: VERSION, priority: 'P0', title: id, done: id, kind: 'implement', world: 'ops',
          route: 'goal', why: 'placed', status: 'placed', batch: 'b-running', host: 'msb1',
          attempts: 0, at: at(0).toISOString(), triedHosts: [],
        }])),
      };
      writeFileSync(join(dirA, 'ledger.json'), JSON.stringify({
        goals: initialGoals,
        batches: {
          'b-running': { id: 'b-running', host: 'msb1', goals: placedIds, at: at(0).toISOString(), state: 'placed', account: null },
        },
        pregates: {},
      }));
      const boardCells: BoardItem[] = [
        ...Object.keys(initialGoals).map(id => ({
          id, title: id, priority: 'P0', status: 'yellow', doneCriterion: `${id} verified`, contract: simCellContract(id),
        })),
        ...makeBoard(45),
      ];
      const mailsA: Array<{ to: string; body: string }> = [];
      const portsA: ConductorPorts = {
        boards: () => [VERSION],
        boardList: () => boardCells,
        boardSet: () => true,
        throughput: () => ({ lands: 5, target: 30 }),
        brain: async () => null,
        hosts: () => ['minih', 'spot-aws-1'],
        batchHost: hostname => ({ hostname, cpus: 8, load1: 1, freeRamMb: 32_000, totalRamMb: 32_000 }),
        preemptible: h => h.startsWith('spot-'),
        implementationCap: () => 6,
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: true, detail: 'ok' }),
        readBatch: () => null,
        pregateStart: () => ({ ok: true, detail: 'sim' }),
        pregatePoll: () => null,
        prView: () => null,
        prReady: () => false,
        mail: (_k, _from, to, body) => { mailsA.push({ to, body }); return true; },
      };
      for (const [step, min] of [[1, 0], [2, 25]] as const) {
        const d: ConductorDeps = { runId: `run-a-${step}`, dir: dirA, ports: portsA, policy, now: at(min) };
        for (const op of ['read', 'execution', 'place', 'report']) await runConductorNode(op, d);
      }
      const tickA = json(join(home(rootA), 'tick.json'));
      const stuckA = JSON.parse(readFileSync(join(dirA, 'place-stuck.json'), 'utf8')) as { ids: string[] };
      const candA = JSON.parse(readFileSync(join(dirA, 'candidates.json'), 'utf8')) as { capacity: { queued: number; freeHosts: number } };
      const saw = JSON.stringify({ tickA, stuckA, capacity: candA.capacity, failed: failures(rootA) });
      assert.equal(tickA.placeable, 45, saw);
      assert.equal(tickA.low, null, saw);
      assert.equal(tickA.idle, null, saw);
      assert.deepEqual(stuckA.ids, []);
      assert.equal(candA.capacity.queued, 8, saw);
      assert.equal(candA.capacity.freeHosts, 2, saw);
      assert.equal(failures(rootA).length, 0, saw);

      // Case A2: the cap leaves room for one more, so a tick places some goals and then meets the cap. The rest wait for room, they are
      // not stuck: the next read still counts every one of them as queued.
      const rootA2 = join(ctx.universeRoot, 'case-a2');
      const dirA2 = join(rootA2, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirA2, { recursive: true });
      const { [placedIds[0]!]: _free, ...goalsA2 } = initialGoals;
      writeFileSync(join(dirA2, 'ledger.json'), JSON.stringify({ goals: goalsA2, pregates: {}, batches: {
        'b-running': { id: 'b-running', host: 'msb1', goals: placedIds.slice(1), at: at(0).toISOString(), state: 'placed', account: null } } }));
      const waitingA2 = () => Object.values((JSON.parse(readFileSync(join(dirA2, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string }> }).goals)
        .filter(g => g.status === 'verified').length;
      const tickA2 = async (step: number, ops: readonly string[]) => {
        for (const op of ops) await runConductorNode(op, { runId: `run-a2-${step}`, dir: dirA2, ports: portsA, policy, now: at(step) });
      };
      await tickA2(1, ['read', 'execution', 'place']);
      const leftA2 = waitingA2();
      assert.ok(leftA2 > 0 && leftA2 < 8, `partial placement expected, ${leftA2} of 8 left`);
      assert.deepEqual((JSON.parse(readFileSync(join(dirA2, 'place-stuck.json'), 'utf8')) as { ids: string[] }).ids, []);
      await tickA2(2, ['read']);
      const queuedA2 = (JSON.parse(readFileSync(join(dirA2, 'candidates.json'), 'utf8')) as { capacity: { queued: number } }).capacity.queued;
      assert.ok(queuedA2 >= leftA2, `${leftA2} goals wait behind the cap, the read counted ${queuedA2}`);

      // Case B: Draining hosts are excluded from freeHosts in read and do not trigger idle breach.
      const rootB = join(ctx.universeRoot, 'case-b');
      const dirB = join(rootB, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirB, { recursive: true });
      writeFileSync(join(dirB, 'ledger.json'), JSON.stringify({ goals: makeVerifiedGoals(2, policy, at(0).toISOString()), batches: {}, pregates: {} }));
      const portsB: ConductorPorts = {
        ...portsA,
        implementationCap: () => 20,
        hosts: () => ['spot-drain-1'],
        drain: h => ({ host: h, signal: 'park', at: baseTime, time: at(0).toISOString() }),
      };
      for (const [step, min] of [[1, 0], [2, 25]] as const) {
        const d: ConductorDeps = { runId: `run-b-${step}`, dir: dirB, ports: portsB, policy, now: at(min) };
        for (const op of ['read', 'execution', 'place', 'report']) await runConductorNode(op, d);
      }
      const candB = JSON.parse(readFileSync(join(dirB, 'candidates.json'), 'utf8')) as { capacity: { freeHosts: number } };
      assert.equal(candB.capacity.freeHosts, 0, JSON.stringify(candB.capacity));
      assert.equal(failures(rootB).length, 0, JSON.stringify(failures(rootB)));

      // Case C: Downstream placement hold (brain-wait) with placeable >= 40 and verified goals queued
      // alerts the placement owner via fleet-place-stall without filing a false supply-refill failure.
      const rootC = join(ctx.universeRoot, 'case-c');
      const dirC = join(rootC, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirC, { recursive: true });
      writeFileSync(join(dirC, 'ledger.json'), JSON.stringify({ goals: makeVerifiedGoals(4, policy, at(0).toISOString()), batches: {}, pregates: {} }));
      const mailsC: Array<{ to: string; body: string }> = [];
      const portsC: ConductorPorts = {
        ...portsA,
        implementationCap: () => 20,
        hosts: () => ['pad-1'],
        launchMission: () => ({ ok: true, id: 'm1' }),
        missionAvailable: () => ({ door: 'native', why: 'ready' }),
        missionBrain: () => ({ wait: 'codex login missing' }),
        mail: (_k, _from, to, body) => { mailsC.push({ to, body }); return true; },
      };
      const policyC = { ...policy, yield: { ...policy.yield, capsuleShare: 0 } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
      for (const [step, min] of [[1, 0], [2, 25]] as const) {
        const d: ConductorDeps = { runId: `run-c-${step}`, dir: dirC, ports: portsC, policy: policyC, now: at(min) };
        await runConductorNode('read', d);
        await runConductorNode('execution', d);
        const planPath = join(dirC, 'execution.json');
        const plan = JSON.parse(readFileSync(planPath, 'utf8')) as { paths: { local: Record<string, string> } };
        plan.paths.local.implement = 'mission';
        writeFileSync(planPath, JSON.stringify(plan));
        await runConductorNode('place', d);
        await runConductorNode('report', d);
      }
      assert.equal(failures(rootC).length, 0, JSON.stringify(failures(rootC)));
      assert.equal(mailsC.some(m => m.to === 'GUARDIAN' && m.body.includes('codex login missing')), true, JSON.stringify(mailsC));

      // Case D: Idle-placement constraint IS enforced when SUPPLY fails to feed verified goals past 20 minutes.
      const rootD = join(ctx.universeRoot, 'case-d');
      const dirD = join(rootD, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirD, { recursive: true });
      for (const [step, min] of [[1, 0], [2, 21]] as const) {
        const now = at(min);
        writeFileSync(join(dirD, 'candidates.json'), JSON.stringify({
          run: `idle-${step}`, at: now.toISOString(), boards: [VERSION], capacity: { freeHosts: 1, why: '1 free' },
          supply: { read: true, depth: { placeable: 40, main: 150, reserve: 100, must: 50, basics: 166, features: 84 }, why: { busy: 5 } },
          skipped: { busy: 5 }, rosterBlocked: ['predecessor'],
        }));
        await observeFleet(rootD, dirD, `idle-${step}`, now, 0);
      }
      const idleFailures = failures(rootD);
      assert.equal(idleFailures.length, 1, JSON.stringify(idleFailures));
      assert.equal(idleFailures[0]!.line, 'SUPPLY roster depth or idle placement breach');
      assert.equal(idleFailures[0]!.ref, 'supply-refill');

      // Case E: Roster-depth constraint IS enforced when placeable < 40 past 15 minutes and triggers supply-refill.
      const rootE = join(ctx.universeRoot, 'case-e');
      const dirE = join(rootE, 'loop-agents', 'fleet-conductor');
      mkdirSync(dirE, { recursive: true });
      for (const [step, min] of [[1, 0], [2, 16]] as const) {
        const now = at(min);
        writeFileSync(join(dirE, 'candidates.json'), JSON.stringify({
          run: `low-${step}`, at: now.toISOString(), boards: [VERSION], capacity: { freeHosts: 1, why: '1 free' },
          supply: { read: true, depth: { placeable: 5, main: 5, reserve: 0, must: 0, basics: 3, features: 2 }, why: { status: 10 } },
          skipped: {},
        }));
        await observeFleet(rootE, dirE, `low-${step}`, now, 1);
      }
      const depthFailures = failures(rootE);
      assert.equal(depthFailures.length, 1, JSON.stringify(depthFailures));
      assert.equal(depthFailures[0]!.line, 'SUPPLY roster depth or idle placement breach');
      const dbE = openTriggerRegistry(rootE);
      const fires = dbE.query("SELECT reason FROM graph_trigger_fires WHERE graph_id = 'supply-refill'").all() as Array<{ reason: string }>;
      dbE.close();
      assert.equal(fires.some(f => f.reason === 'Placeable roster below floor'), true);

      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 5 });
      ctx.recorder.event('supply-depth-idle-constraints', {
        caseAFailures: failures(rootA).length,
        caseBFailures: failures(rootB).length,
        caseCFailures: failures(rootC).length,
        caseDFailures: idleFailures.length,
        caseEFailures: depthFailures.length,
      });
      return { ok: true };
    },
  },
];
