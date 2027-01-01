// RAIL-GRAPH-ACTOR (12-06): the rail graph's install adapter must hand rail-now.sh its actor as RAIL_ACTOR — rail-now.sh forwards
// only RAIL_ACTOR to each self-update (local and over ssh); without it every remote install was refused «no actor».
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { weaveFromOldForm } from '../../src/graph-v2/from-old-form.js';
import { graphDocument, readGraphFile } from '../../src/graph-v2/graph-document.js';

const RAIL_GRAPH = join(import.meta.dir, '..', '..', 'graphs', 'ops', 'rail.yaml');
type RailGraphDoc = { nodes: Array<{ node_id: string; input?: { run?: string } }> };

test('graphs/ops/rail.yaml install run exports RAIL_ACTOR alongside ELANOUS_ACTOR', () => {
  const g = readGraphFile(RAIL_GRAPH) as RailGraphDoc;
  const run = g.nodes.find(n => n.node_id === 'install')?.input?.run ?? '';
  expect(run).toContain('RAIL_ACTOR="${OPS_IN_ACTOR:-graph:rail}"');
  expect(run).toContain('ELANOUS_ACTOR="${OPS_IN_ACTOR:-graph:rail}"');
});

test('graphs/ops/rail.yaml install run exports RAIL_ACTOR alongside ELANOUS_ACTOR in Weave form', () => {
  const { text: weaveText, notCarried } = weaveFromOldForm(readFileSync(RAIL_GRAPH, 'utf8'));
  expect(notCarried).toEqual([]);
  const g = graphDocument(weaveText, RAIL_GRAPH, { justToShow: true }) as RailGraphDoc;
  const run = g.nodes.find(n => n.node_id === 'install')?.input?.run ?? '';
  expect(run).toContain('RAIL_ACTOR="${OPS_IN_ACTOR:-graph:rail}"');
  expect(run).toContain('ELANOUS_ACTOR="${OPS_IN_ACTOR:-graph:rail}"');
});

test('graphs/ops/rail.yaml install run is preserved when lowered to Weave', () => {
  const oldGraph = readGraphFile(RAIL_GRAPH) as RailGraphDoc;
  const oldRun = oldGraph.nodes.find(n => n.node_id === 'install')?.input?.run ?? '';
  const { text: weaveText, notCarried } = weaveFromOldForm(readFileSync(RAIL_GRAPH, 'utf8'));
  expect(notCarried).toEqual([]);
  const weaveGraph = graphDocument(weaveText, RAIL_GRAPH, { justToShow: true }) as RailGraphDoc;
  const weaveRun = weaveGraph.nodes.find(n => n.node_id === 'install')?.input?.run ?? '';
  expect(weaveRun).toBe(oldRun);
});
