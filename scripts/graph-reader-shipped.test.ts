import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import renewal from '../graphs/credential-renewal.yaml';
import { renewalStart } from '../src/res-policy/credential-renewal.js';
import { readGraphSpec } from './video-free-line-test-walker.js';
import { loadSiPipelineAdjacency } from './si-walk-legality.js';

// Direct readers: exercise their own entry points against the files distributed with them.
test('direct graph readers can find the shipped start and nodes', () => {
  expect(renewalStart(renewal)).toBe('classify');
  const si = loadSiPipelineAdjacency(resolve('graphs/units/si-pipeline/si-pipeline.yaml'));
  expect(si.declaredNodes.has(si.entryNode)).toBe(true);
  for (const file of ['video-production-pipeline.declaration.yaml', 'broll-line.yaml', 'character-video-standard.yaml', 'vlog-found-footage-pipeline.declaration.yaml', 'film-production-standard.yaml']) {
    const { spec, error } = readGraphSpec(resolve('graphs/video', file));
    expect(error).toBeUndefined();
    const graph = spec as unknown as { entry_node: string; nodes: { node_id: string }[]; terminal_nodes: string[]; edges: unknown[] };
    expect(graph.nodes.some(n => n.node_id === graph.entry_node)).toBe(true);
    expect(graph.terminal_nodes).not.toEqual([]);
    expect(graph.edges).not.toEqual([]);
  }
});
