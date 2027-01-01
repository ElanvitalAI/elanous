import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-7CBBB45C-22334-1-PROOF',
  title: 'Sim-scene goals ship with their intended title',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'conductor');
    mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    const candidate = { id: 'GENERATED', version: '0.5.1', priority: 'P0', title: 'Generated board title', done: 'works', kind: 'sim-scene' as const, world: 'supervisors' };
    const generated = writeGoal(candidate, 'brief', policy);
    if (!generated.startsWith('# Generated board title\n')) return simWorldFailure('generated scene goal lacks the board heading');
    const titles: string[] = [];
    const ports = { shipToHq: ({ title }: { title: string }) => { titles.push(title); return { ok: true, pr: 101, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'scene-heading-proof' };
    const rows = [
      ['GENERATED', generated, 'Generated board title'],
      ['LEGACY', 'SIM-SCENE LEGACY — old goal', 'Legacy board title'],
      ['AUTHORED', 'SIM-SCENE AUTHORED — old goal\n\n# Authored title', 'Board title'],
      ['REFUSED', 'arbitrary text', 'Board title'],
      ['INVALID', 'SIM-SCENE INVALID — old goal', 'none'],
    ];
    const goals = Object.fromEntries(rows.map(([id, goal, title]) => [id!, { ...candidate, id, goal, title, status: 'ship', at: d.now.toISOString(), triedHosts: [], summary: 'finished', ship: { host: 'worker', branch: 'fleet/cell', tries: 0 } }]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    const first = await nodeShipRound(d);
    const second = await nodeShipRound(d);
    ctx.recorder.event('scene-heading.shipped', { titles, first: first.shipped, second: second.shipped });
    if (JSON.stringify(titles) !== JSON.stringify(['Generated board title', 'Legacy board title', 'Authored title'])) return simWorldFailure(`wrong shipped titles: ${JSON.stringify(titles)}`);
    if (!first.shipped.REFUSED?.includes('Goal heading is missing')) return simWorldFailure('arbitrary headingless goal was not refused');
    if (!second.shipped.INVALID?.includes('Goal heading is missing')) return simWorldFailure('invalid board title was not refused');
    if (!first.queued.includes(101)) return simWorldFailure('shipment was not queued');
    return { ok: true };
  },
}];
