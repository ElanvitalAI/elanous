import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getNodeKindRegistration, registerNodeKind, unregisterPluginNodeKind, type NodeKindEntry } from '../graph-kinds/registry.js';
import { runGraph } from './runner.js';

import type { GraphSkillRunner } from '../workflow-runtime/nodes/skill.js';

async function runSkillGraph(runSkill: GraphSkillRunner) {
  const root = mkdtempSync(join(tmpdir(), 'skill-node-'));
  const entry: NodeKindEntry = {
    graph: 'harness', kind: 'skill-envelope-test:invoke', plugin: 'skill-envelope-test',
    description: 'Exercise the skill executor', core: false,
    schema: { type: 'object' }, run: { skill: { name: 'plain-skill' } },
  };
  expect(registerNodeKind(entry)).toEqual({ ok: true });
  const registered = getNodeKindRegistration(entry.graph, entry.kind)!;
  try {
    const graph = join(root, 'graph.yaml');
    writeFileSync(graph, `
apiVersion: elanous.dev/graph/v2
graph: { id: skill-envelope-test, version: 1.0.0, layer: flow, purpose: verify skill envelope }
entry: invoke
nodes:
  - id: invoke
    type: skill-envelope-test:invoke
    with: { ask: Summarize, with: { topic: graphs } }
edges:
  - { from: invoke, on: outcome, map: { done: done, rework: rework, needs-human: needs-human, failed: failed } }
terminal: [done, rework, needs-human, failed]
`);
    const state = await runGraph(graph, { quiet: true, deps: { root, toolNode: { runSkill } } });
    const output = state.nodes.find(node => node.nodeId === 'invoke')?.output;
    if (typeof output !== 'string') throw new Error('Skill node did not produce a serialized envelope');
    return { state, output: JSON.parse(output) };
  } finally {
    unregisterPluginNodeKind(entry.graph, entry.kind, entry.plugin!, registered);
    rmSync(root, { recursive: true, force: true });
  }
}

test('run: skill supplies the default envelope and routes a fileless result to done', async () => {
  const calls: unknown[] = [];
  const { state, output } = await runSkillGraph(async (slug, ask, options) => {
    calls.push({ slug, ask, with: options.with });
    return 'Summary';
  });
  expect(output).toMatchObject({ outcome: 'done', result: 'Summary', evidence: { files: [] } });
  expect(state.status).toBe('done');
  expect(calls).toEqual([{ slug: 'plain-skill', ask: 'Summarize', with: { topic: 'graphs' } }]);
});

test.each([
  ['done', 'done'],
  ['rework', 'rework'],
  ['needs-human', 'needs-human'],
  ['failed', 'failed'],
] as const)('run: skill routes %s to %s and preserves structured output', async (outcome, terminal) => {
  const mediaRef = 'file:///synthetic/brief.txt';
  const result = { brief: 'Graph summary' };
  const { state, output } = await runSkillGraph(async () => ({ outcome, result, evidence: { files: [mediaRef] } }));
  expect(output).toMatchObject({ outcome, result, evidence: { files: [mediaRef] } });
  expect(state.path.at(-1)).toBe(terminal);
});

test('run: skill routes an execution error to failed with empty evidence', async () => {
  const { state, output } = await runSkillGraph(async () => { throw new Error('skill unavailable'); });
  expect(output).toMatchObject({ outcome: 'failed', error: 'skill unavailable', evidence: { files: [] } });
  expect(state.path.at(-1)).toBe('failed');
});
