// A goal that never started, because its server was being emptied or taken back, goes on elsewhere: no cause to find, no try spent.
// The shipped policy and conductor nodes, fake servers.
import { nodeAutopsy, nodeHarvest, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { NOT_STARTED } from '../../../worker/spot-checkpoint.js';
import { batchRow, goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-SERVER-TAKEN-BACK-IS-NO-GOAL-FAULT', title: 'A goal that did not start because its server was taken back goes to another server and pays nothing',
  async run(ctx) {
    const w = world(ctx.universeRoot, 'taken-back', { goals: [{ ...goal('G', 'placed', 'B1'), attempts: 1 }, goal('OWN', 'placed', 'B2')], batches: [batchRow('B1', ['G']), batchRow('B2', ['OWN'])], hosts: ['h1', 'h2'] });
    const mail: string[] = [], said: Record<string, [string, string]> = { B1: ['G', NOT_STARTED], B2: ['OWN', 'tests failed: 3 expect() calls'] };
    w.seen.ended = ['B1', 'B2'];
    const ports = { ...w.d('x').ports, mail: (id: string) => { mail.push(id); return true; },
      readBatch: (_: string, id: string) => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: said[id]![0], state: 'stopped', summary: said[id]![1] }] }) } as unknown as ConductorPorts;
    nodeHarvest({ ...w.d('harvest'), ports }); nodeAutopsy({ ...w.d('autopsy', 1), ports });
    const g = w.goals().G!, own = w.goals().OWN!;
    const seen = { status: g.status, attempts: g.attempts, wait: g.wait?.code ?? null, unnamedRetry: !!g.unnamedRetry, triedHosts: g.triedHosts, asked: mail.filter(id => id.startsWith('cause-unnamed:G')).length };
    ctx.recorder.event('taken-back', seen);
    const want = { status: 'verified', attempts: 1, wait: null, unnamedRetry: false, triedHosts: ['h1'], asked: 0 };
    if (JSON.stringify(seen) !== JSON.stringify(want)) return simWorldFailure(`the goal goes on elsewhere and pays nothing: expected ${JSON.stringify(want)}, observed ${JSON.stringify(seen)}`);
    if (own.cls === 'infra' || own.status === 'verified' && own.attempts === 0) return simWorldFailure(`a goal's own failure stays its own: observed ${JSON.stringify({ status: own.status, cls: own.cls, attempts: own.attempts })}`);
    return { ok: true };
  },
}];
