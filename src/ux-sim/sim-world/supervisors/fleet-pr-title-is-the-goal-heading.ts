import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PR-TITLE-IS-THE-GOAL-HEADING',
  title: 'Fleet shipment carries the goal heading',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const now = new Date('2026-12-26T00:00:00Z');
    async function shipment(name: string, title: unknown) {
      const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
      const goal = { id: 'CELL', version: '0.4.29', kind: 'implement', world: 'supervisors', priority: 'P1', title, done: 'works', route: 'goal', why: '', status: 'ship', attempts: 0, at: now.toISOString(), triedHosts: [], goal: 'Read first: DIRECTOR\n\n# The actual goal heading\nWork', summary: 'finished', ship: { host: 'fake', branch: 'fleet/cell', tries: 0 } };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: goal }, batches: {}, pregates: {} }));
      const sent: string[] = [];
      const ports = { shipToHq: (input: { title: string }) => { sent.push(input.title); return { ok: true, pr: 77, head: 'a'.repeat(40) }; }, mail: () => true, boardSet: () => true } as unknown as ConductorPorts;
      const deps = { dir, runId: name, now, policy, ports } as ConductorDeps;
      await nodeShipRound(deps);
      return { sent, goal: readLedger(deps).goals.CELL! };
    }
    const valid = await shipment('valid', 'The actual goal heading');
    if (valid.sent[0] !== 'The actual goal heading') return simWorldFailure('C1 title differs from goal heading', JSON.stringify(valid.sent));
    for (const [name, title] of [['missing', undefined], ['blank', '   '], ['none', 'None']] as const) {
      const refused = await shipment(name, title);
      if (refused.sent.length !== 0 || !String(refused.goal.ship?.why ?? refused.goal.why).includes('heading')) return simWorldFailure('C2 E1 missing heading was not refused', JSON.stringify({ name, refused }));
    }
    ctx.recorder.event('goal-heading-shipped', { title: valid.sent[0], missingRefused: true });
    return { ok: true };
  },
}];
