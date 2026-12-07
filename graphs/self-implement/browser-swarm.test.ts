import { expect, test } from 'bun:test';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseGraphTemplateYaml } from '../../src/self-implement/graph-yaml.js';

test('the declared swarm contract is the live graph and gates its single decision on verification', () => {
  const contract = resolve(import.meta.dir, 'browser-swarm.yaml');
  const live = resolve(import.meta.dir, '../browser-world/swarm.yaml');
  expect(realpathSync(contract)).toBe(realpathSync(live));
  const parsed = parseGraphTemplateYaml(readFileSync(contract, 'utf8'), contract);
  expect(parsed.errors).toEqual([]);
  const graph = parsed.template!;
  expect(graph.entryNode).toBe('captain');
  expect(graph.nodes.filter(node => node.kind === 'decision').map(node => node.nodeId)).toEqual(['decision']);
  expect(graph.nodes.find(node => node.nodeId === 'members')?.recipe).toBe('handler:browser-swarm-members');
  expect(graph.nodes.find(node => node.nodeId === 'verify')?.recipe).toBe('handler:browser-swarm-verify');
  expect(graph.edges.find(edge => edge.from === 'verify')?.map).toMatchObject({ done: 'decision', failed: 'failed' });
});
