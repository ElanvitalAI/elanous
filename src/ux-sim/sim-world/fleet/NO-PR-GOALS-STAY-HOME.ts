// NO-PR-GOALS-STAY-HOME — «run this check once, edit nothing» went to the fleet as code goals whenever HQ had no free slot. The check exists only
// at HQ, no pull request can come of it, and every run was counted as a failed body. Real: the shipped template, the Elan's start, the
// conductor's overflow door and read node, the yield, the funnel and RUN-DOCTOR's reading. Given: a busy host and the ledger of that night.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fleetFailures } from '../../../kit/fleet-conductor/doctor-triage.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeRead, readLedger, type BatchRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { harvestFunnel } from '../../../kit/fleet-conductor/harvest-funnel.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const graphs = resolve(fileURLToPath(import.meta.url), '../../../../../graphs');
const HOUR = 3_600_000, NOW = new Date('2026-12-23T16:00:00Z'), ENDED = '2026-12-23T15:30:00.000Z';
const CHECK = 'ELAN-ELAN-SCALE-CAPSULE-TASK-149-CAPSULE-JUDGE-BUTLER-CAP-9263-JUDGE-CAN';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-PR-GOALS-STAY-HOME', title: 'An order to run one check never becomes a fleet goal, and the ones that did are closed and counted apart',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const d = { dir, runId: 'scene', now: NOW, policy: loadFleetConductorPolicy(), ports: { boards: () => ['sim'], boardList: () => [], roster: () => [], hosts: () => [], throughput: () => ({ lands: 0, target: 30 }),
      openPrsStrict: () => ({ prs: [], fetchedAt: +NOW }), mergedPrs: () => new Set<number>(), boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }) } as unknown as ConductorPorts } as ConductorDeps;

    // C1: HQ has no free slot. The shipped template's Elan is told to wait, and its own door runs the check there.
    const store = new WorkerRegistryStore(join(root, 'workers.sqlite'), () => NOW), policy = loadWorkerFleetPolicy();
    try {
      resetElanWorldCache();
      const start = (name: string, goal: string) => startElan({ goal, doneWhen: ['probe:door-ran'], owner: 'capsule:sim' }, {
        template: lintAgentDir(join(graphs, 'loop-agents/_templates', name), { triggersDir: join(graphs, 'triggers') }).compiled!, fleet: createWorkerFleet({ store, policy, drivers: [] }), worldGuide: null,
        overflowFleet: conductorOverflowFleet({ dir, staleMin: 10, policy, world: 'ops', version: 'elan', now: () => NOW }),
        minimalWorld: () => { const w = minimalWorld({ stateRoot: join(root, 'pc'), localOrgan: 'child-harness', cwd: root, universe: 'sim', envKeep: ['PATH'] });
          return { ...w, host: { hostname: 'sim-hq', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 4, load1: 90 }, locations: { ...w.locations, repo: root } }; },
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now: () => NOW, sleep: async () => {}, log: () => {}, holder: 'scene', approval: { ask: async () => null },
      } as unknown as ElanDeps);
      const answer = await start('scale-capsule-task', 'Capsule judge-butler-cap-9263 (judge-candidate): pregate PR 49138 at head abcdef012345. Run exactly this command once from the repository root, edit no file: pregate 49138 --light');
      assert.ok('refused' in answer, 'the Elan does not start on a full host'); assert.match(answer.refused, /no organ capacity/);
      assert.deepEqual(Object.keys(readLedger(d).goals), [], 'and nothing went to the fleet');
    } finally { store.close(); }

    // C2: the rows of that night. The waiting one is closed at the next read, the one that is out keeps its body, and RUN-DOCTOR does not bring one back.
    const row = (id: string, status: string, batch?: string): GoalRow => ({ id, version: 'sim', title: id, done: 'works', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', why: 'x', status, at: ENDED, external: true,
      ...(batch ? { batch } : {}), triedHosts: [] } as unknown as GoalRow);
    const batch = (id: string, goal: string, cls: string, pr?: number): BatchRow => ({ id, host: 'spot', goals: [goal], at: ENDED, finishedAt: ENDED, state: 'harvested', executionPath: 'subagent', hostClass: 'spot', goalKinds: { [goal]: 'implement' },
      ...(pr ? { produced: { [goal]: `pr:${pr}` } } : {}), outcomes: [{ goal, class: cls, reason: cls }] } as unknown as BatchRow);
    const goals = { [CHECK]: row(CHECK, 'carded', 'b1'), [`${CHECK}-OUT`]: row(`${CHECK}-OUT`, 'placed'), CODE: row('CODE', 'carded', 'b2'), MADE: row('MADE', 'done', 'b3') };
    const batches = { b1: batch('b1', CHECK, 'no-change'), b2: batch('b2', 'CODE', 'agent-fail'), b3: batch('b3', 'MADE', 'pr', 7) };
    const doctor = fleetFailures(goals, batches, { now: +NOW, windowMs: 6 * HOUR, settleMs: 0, waitMs: 0 });
    assert.equal(doctor.settled, doctor.open.length, 'its repair rate leaves them out too');
    assert.deepEqual(doctor.open.map(f => f.goal), ['CODE'], 'RUN-DOCTOR is asked about work a body can do');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    await nodeRead(d);
    const after = readLedger(d).goals;
    assert.deepEqual([after[CHECK]?.status, after[`${CHECK}-OUT`]?.status, after.CODE?.status], ['failed', 'placed', 'carded']);

    // C3: one pull request of two tries, and the third run on a line of its own.
    const path = executionYield(Object.values(batches), '2026-12-23T12:00:00.000Z', 'pr', NOW.toISOString()).spot.implement!.subagent;
    assert.deepEqual([path.goals, path.outputs], [2, 1]);
    const [hour] = harvestFunnel({ goals, batches, pregates: {} }, () => false, +NOW - 6 * HOUR);
    assert.deepEqual([hour!.harvested, hour!.opened, (hour as { noPr?: number }).noPr], [2, 1, 1]);
    return { ok: true };
  },
}];
