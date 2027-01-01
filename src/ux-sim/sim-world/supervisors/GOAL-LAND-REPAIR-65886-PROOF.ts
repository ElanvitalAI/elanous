import { simWorldScenarios as recovery } from './GOAL-FU-RECOVERY-B044D247FEA197372B98-22348-PROOF.js';
import { loadFleetConductorPolicy, takeShipTicketsFromLedger, type ConductorDeps, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65886-PROOF',
  title: 'Refused shipments and scene titles both reach shipping',
  async run(ctx) {
    const result = await recovery[0]!.run(ctx);
    if (!result.ok) return result;
    const now = new Date('2026-12-22T03:00:00.000Z');
    const d = { dir: ctx.universeRoot, now, runId: 'scene', policy: loadFleetConductorPolicy(), ports: {} } as ConductorDeps;
    const l = { pregates: {}, batches: {}, goals: {
      scene: { id: 'scene', title: 'Scene board title', goal: 'SIM-SCENE scene — a scene', status: 'ship', ship: { host: 'worker', branch: 'work/scene', tries: 0 } },
    } } as unknown as Ledger;
    const ticket = takeShipTicketsFromLedger(d, l)[0];
    if (ticket?.goalHeading !== 'Scene board title') return simWorldFailure('scene title was not preserved', JSON.stringify(ticket));
    ctx.recorder.event('scene-title-shipped', { title: ticket.goalHeading });
    return { ok: true };
  },
}];
