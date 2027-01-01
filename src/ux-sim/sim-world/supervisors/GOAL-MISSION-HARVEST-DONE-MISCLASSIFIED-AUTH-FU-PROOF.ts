import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MISSION-HARVEST-DONE-MISCLASSIFIED-AUTH-FU-PROOF',
  title: 'Completed mission summaries cannot hold a provider or trigger relaunch',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const missionHarvest = loadMissionHarvestPolicy();
    const now = new Date('2026-12-19T00:00:00Z');
    const head = 'a'.repeat(40);
    // Keep even the stale zero-item try identical. Only mission status distinguishes the control.
    for (const status of ['done', 'failed'] as const) {
      const dir = join(ctx.universeRoot, status);
      const registration = registerSupervisorMission(dir, missionHarvest, {
        missionId: '11111111-aaaa-4bbb-8ccc-000000000001', host: 'worker-a', cell: 'SIM-AUTH', version: '0.4.20',
        priority: 'P1', title: 'Auth regression', branch: 'OP/sim-auth', checkout: '~/wt/sim-auth', base: 'main', seat: 'OP', claim: false,
      }, now);
      if (!registration.ok) return { ok: false, diff: JSON.stringify(registration) };
      const holds: string[] = [];
      const relaunches: string[] = [];
      let landings = 0;
      const ports: Partial<ConductorPorts> = {
        hosts: () => ['worker-a'],
        readMission: () => ({
          status, summary: '#46681 must1 OPEN · investigated 401 Unauthorized and zero-turn',
          tried: [{ body: 'codex', class: 'failed', why: '401 Unauthorized', items: 0, output: false }],
        }),
        degrade: (_, provider) => { holds.push(provider); },
        relaunchMission: (_host, _checkout, _id, agent) => { relaunches.push(agent); return { ok: true, id: 'retry' }; },
        missionPushCheck: () => ({ ok: true }), missionBranch: () => ({ ahead: 1, head }),
        missionInMain: () => { landings++; return { landed: true, via: 'ancestor', main: head, pr: 46681 }; },
        mainSubjects: () => [],
      };
      const deps = { dir, policy, missionHarvest, now, ports: ports as ConductorPorts, runId: status };
      nodeHarvest(deps);
      if (status === 'done') nodeHarvest({ ...deps, runId: 'repeat' });
      const goal = readLedger(deps).goals['SIM-AUTH'];
      const observed = { status, holds, relaunches, landings, summary: goal?.summary, goal: goal?.status };
      ctx.recorder.event('mission-harvest', observed);
      const pass = status === 'done'
        ? holds.length === 0 && relaunches.length === 0 && landings === 1 && goal?.status === 'done'
          && goal.summary === '#46681 must1 OPEN · investigated 401 Unauthorized and zero-turn'
        : holds.length === 1 && holds[0] === 'codex' && relaunches.length === 1 && relaunches[0] === 'agy' && landings === 0;
      if (!pass) return { ok: false, diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
