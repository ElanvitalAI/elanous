import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62749-PROOF',
  title: 'The converted release graph preserves the packed service gate',
  async run(ctx) {
    const file = resolve('graphs/release/release-loop.yaml');
    const result = lowerGraphV2(readFileSync(file, 'utf8'), { label: file, trustedRecipes: true, withoutUnits: true });
    const nodes = Object.fromEntries((result.template?.nodes ?? []).map(node => [node.nodeId, node]));
    const edges = Object.fromEntries((result.template?.edges ?? []).map(edge => [edge.from, edge]));
    const actual = {
      errors: result.errors,
      cap: result.template?.v2?.cap,
      service: nodes['packed-service'] && [nodes['packed-service'].nodeId, nodes['packed-service'].kind, nodes['packed-service'].recipe, nodes['packed-service'].maxVisits],
      prepare: edges.prepare,
      next: edges['packed-service'],
    };
    const expected = {
      errors: [],
      cap: 'L3',
      service: ['packed-service', 'gate', 'cmd:packed-service', 1],
      prepare: { from: 'prepare', on: 'outcome', map: { ok: 'packed-service', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' } },
      next: { from: 'packed-service', on: 'outcome', map: { ok: 'upgrade', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' } },
    };
    ctx.recorder.event('release-graph-carried', { actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify(actual), JSON.stringify(expected));
    return { ok: true };
  },
}];
