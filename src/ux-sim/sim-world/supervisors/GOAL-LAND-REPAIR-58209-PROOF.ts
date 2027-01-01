import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, registerManualShipBatch, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { loadMissionHarvestPolicy, readMissionInbox, registerSupervisorMission, registrationRefusal } from '../../../kit/fleet-conductor/mission-harvest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const registration = {
  missionId: '11111111-aaaa-4bbb-8ccc-000000000001',
  host: 'worker-a', cell: 'LAND-REPAIR-58209', version: '0.4.17', priority: 'P0',
  title: 'repair the merged supervisor mission', branch: 'OP/land-repair-58209', checkout: '~/fleet-work/wt/land-repair-58209',
  base: 'main', seat: 'OP', claim: false,
  goal: 'LAND-REPAIR-58209', goalText: '# Repair the merged supervisor mission',
  duplicateOverrideReason: 'repair registration is explicitly owned by this host',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58209-PROOF',
  title: 'Repaired mission harvest keeps the PR goal and main duplicate override fields together',
  async run(ctx) {
    loadFleetConductorPolicy();
    const policy = loadMissionHarvestPolicy();
    const accepted = registrationRefusal(registration);
    if (accepted !== null) return simWorldFailure('merged registration fields must remain accepted', accepted);
    const refused = registrationRefusal({ ...registration, duplicateOverrideReason: '  ' });
    if (refused !== 'duplicate override requires a nonblank reason') return simWorldFailure('main duplicate override validation must remain strict', String(refused));

    const dir = join(ctx.universeRoot, 'mission-harvest');
    const written = registerSupervisorMission(dir, policy, registration, new Date('2026-12-30T00:00:00Z'));
    if (!written.ok) return simWorldFailure('valid repaired registration must be written', written.why);
    const inbox = readMissionInbox(dir, policy, 0);
    const row = inbox.rows[0];
    if (inbox.refused.length !== 0 || !row || row.goalText !== registration.goalText || row.duplicateOverrideReason !== registration.duplicateOverrideReason) {
      return simWorldFailure('harvest must preserve both authored goal text and duplicate override reason', JSON.stringify({ rows: inbox.rows, refused: inbox.refused }));
    }
    const titles: string[] = [];
    const conductorPolicy = loadFleetConductorPolicy();
    const ports = { preemptible: () => true, hosts: () => ['worker-a'],
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'legacy', state: 'done', summary: 'CAPSULE_SHIP legacy branch=capsule/legacy head=abcdef1234567890' }] }),
      shipToHq: (input: { title: string }) => { titles.push(input.title); return { ok: true, pr: 123, head: 'abcdef1234567890' }; },
    } as unknown as ConductorPorts;
    const deps = { dir: join(ctx.universeRoot, 'conductor'), now: new Date('2026-12-11T09:00:00Z'), policy: conductorPolicy, ports, runId: 'proof' };
    if (!registerManualShipBatch(deps, { id: 'batch', host: 'worker-a', env: conductorPolicy.ship.env, goals: [{ id: 'legacy', title: 'Legacy work' }] })) return simWorldFailure('legacy batch must register', 'registration refused');
    nodeHarvest(deps);
    const firstShip = await nodeShipRound(deps);
    nodeHarvest(deps);
    const secondShip = await nodeShipRound(deps);
    if (JSON.stringify({ first: firstShip.queued, second: secondShip.queued, titles }) !== JSON.stringify({ first: [123], second: [], titles: ['Legacy work'] })) return simWorldFailure('legacy work must ship once with its title', JSON.stringify({ first: firstShip.queued, second: secondShip.queued, titles }));
    ctx.recorder.event('land.repair.58209.proof', { goalText: row.goalText, duplicateOverrideReason: row.duplicateOverrideReason });
    return { ok: true };
  },
}];
