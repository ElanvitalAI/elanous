import { describe, expect, test } from 'bun:test';
import { oldFormText, readGraphFile } from '../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { PIPELINE_EDGES_BY_NODE, TERMINAL_STAGES_BY_NODE } from './pipeline-shape.js';
import { parseGraphTemplateYaml } from './graph-yaml.js';

const pipelinePath = fileURLToPath(new URL('../../graphs/units/si-pipeline/si-pipeline.yaml', import.meta.url));
const text = oldFormText(readFileSync(pipelinePath, 'utf8'), pipelinePath);
const graph = readGraphFile(pipelinePath) as {
  graph_id: string; entry_node: string; terminal_nodes: string[];
  nodes: { node_id: string; recipe: string }[];
  edges: { from: string; on: string; map: Record<string, string> }[];
};
const nodes = Object.keys(PIPELINE_EDGES_BY_NODE) as (keyof typeof PIPELINE_EDGES_BY_NODE)[];

describe('self-implement pipeline declaration', () => {
  test('valid graph has the eight pipeline nodes and declared terminal stages', () => {
    expect(parseGraphTemplateYaml(text).errors).toEqual([]);
    expect(graph.graph_id).toBe('si-pipeline');
    expect(graph.entry_node).toBe('implement');
    expect(graph.nodes.filter(n => nodes.includes(n.node_id as typeof nodes[number])).map(n => n.node_id)).toEqual(nodes);
    expect(new Set(graph.terminal_nodes)).toEqual(new Set(Object.values(TERMINAL_STAGES_BY_NODE).flat()));
  });

  test('outcomes and control flow match the source declarations exactly', () => {
    for (const id of nodes) {
      const edge = graph.edges.find(e => e.from === id);
      expect(edge?.on).toBe('outcome');
      const map = edge?.map ?? {};
      for (const stage of TERMINAL_STAGES_BY_NODE[id]) {
        expect(map[stage]).toBe(stage === 'gate-failed' ? 'gate-stop' : stage);
      }
      const terminalStages = new Set(graph.terminal_nodes);
      const flow = Object.entries(map).filter(([outcome]) => !terminalStages.has(outcome)).map(([outcome, dest]) => {
        if (outcome !== 'rework') return dest;
        expect(dest).toBe('decide-recovery');
        return graph.edges.find(candidate => candidate.from === dest)?.map.rework;
      });
      expect(flow.sort()).toEqual([...PIPELINE_EDGES_BY_NODE[id]].sort());
      expect(graph.nodes.find(n => n.node_id === id)?.recipe).toBe(`handler:si-${id}`);
    }
  });

  test('implement-loop contains all pipeline nodes', () => {
    const loop = readGraphFile(fileURLToPath(new URL('../../graphs/implement-loop.yaml', import.meta.url))) as { nodes: { node_id: string }[] };
    const ids = loop.nodes.map(n => n.node_id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const node of nodes) expect(ids).toContain(node);
    expect(ids.length).toBeGreaterThan(nodes.length);
  });
});
