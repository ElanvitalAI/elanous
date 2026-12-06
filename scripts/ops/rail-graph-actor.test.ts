// RAIL-GRAPH-ACTOR (12-06): the rail graph's install adapter must hand rail-now.sh its actor as RAIL_ACTOR — rail-now.sh forwards
// only RAIL_ACTOR to each self-update (local and over ssh); without it every remote install was refused «no actor».
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

test('graphs/ops/rail.yaml install run exports RAIL_ACTOR alongside ELANOUS_ACTOR', () => {
  const g = parse(readFileSync(join(import.meta.dir, '..', '..', 'graphs', 'ops', 'rail.yaml'), 'utf8')) as { nodes: Array<{ node_id: string; input?: { run?: string } }> };
  const run = g.nodes.find(n => n.node_id === 'install')?.input?.run ?? '';
  expect(run).toContain('RAIL_ACTOR="${OPS_IN_ACTOR:-graph:rail}"');
  expect(run).toContain('ELANOUS_ACTOR="${OPS_IN_ACTOR:-graph:rail}"');
});
