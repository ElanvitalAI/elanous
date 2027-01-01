// The fleet scene exercises the real placement, shipment ticket and result path. Host and shipping ports are simulated.
import { simWorldScenarios as fleet } from '../fleet/SPOT-MISSION-KEPT-FOR-HQ-TO-SHIP.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-B044D247FEA197372B98-22348-PROOF',
  title: 'A refused shipment is kept for HQ rather than run again',
  async run(ctx) {
    const launch = await fleet[0]!.run(ctx);
    if (!launch.ok) return launch;
    // The same refusal may arrive at harvest rather than during launch.
    const dir = join(ctx.universeRoot, 'harvest-refused'); mkdirSync(dir, { recursive: true });
    const start = '2026-12-22T03:00:00.000Z', head = 'a'.repeat(40);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {},
      goals: { m: { id: 'm', title: 'A real board title', goal: 'Edit.', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at: start, triedHosts: [], batch: 'b' } },
      batches: { b: { id: 'b', host: 'worker', goals: ['m'], at: start, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local' } } }));
    const sent: { host: string; branch: string; repo?: string; title: string; expectedHead?: string }[] = [];
    const ports = { hosts: () => ['worker'], mail: () => true,
      readMission: () => ({ status: 'failed', summary: `HQ shipment refused for mission m after 1 attempt(s); branch work/m kept on worker in /tmp/repo: head=${head}` }),
      shipToHq: (input: { host: string; branch: string; repo?: string; title: string; expectedHead?: string }) => { sent.push(input); return { ok: true, pr: 77, head }; },
    } as unknown as ConductorPorts;
    const deps = { dir, now: new Date('2026-12-22T03:01:00.000Z'), runId: 'recovery', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(deps);
    if (!readLedger(deps).goals.m?.ship?.keptFromRefusal) return simWorldFailure('harvest did not keep the refusal', 'missing refused shipment');
    await nodeShipRound(deps);
    if (sent.length !== 1 || sent[0]?.host !== 'worker' || sent[0]?.branch !== 'work/m' || sent[0]?.repo !== '/tmp/repo' || sent[0]?.expectedHead !== head || sent[0]?.title !== 'A real board title' || readLedger(deps).goals.m?.pr !== 77) return simWorldFailure('harvested refusal was not shipped', JSON.stringify(sent));
    ctx.recorder.event('harvest-refused-shipped', { title: sent[0].title });
    return { ok: true };
  },
}];
