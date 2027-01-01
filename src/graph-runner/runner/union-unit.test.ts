import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { draftElanBundle } from '../../loop-agent/v3/agent-draft.js';
import { readElanTemplate } from '../../loop-agent/v3/hire-checks.js';
import { runGraph } from '../runner.js';
import { createElanUnitHandler } from './elan-unit.js';
import { createUnionUnitHandler } from './union-unit.js';

const weave = (way: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: union-weave, version: 1.0.0, layer: flow, purpose: test a union cell }
entry: debate
nodes:
  - { id: debate, type: subgraph, call: 'union:${way}@^1', with: { question: What next?, parts: [north, south] }, budget: { inner_steps: 4 } }
  - { id: next, type: subgraph, call: 'elan:writer@^1', with: { goal: '$debate.result.answer' }, budget: { inner_steps: 4 } }
edges:
  - { from: debate, on: outcome, map: { done: next, open: next, failed: failed } }
  - { from: next, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`;

test('a debate cell calls the shipped Union and passes its answer onward', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-cell-'));
  try {
    const path = join(root, 'weave.yaml'); writeFileSync(path, weave('group-chat')); writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const dir = join(root, 'elans', 'writer'); mkdirSync(dir, { recursive: true });
    const bundle = draftElanBundle({ id: 'writer', title: 'Writer', soul: 'Write a letter' }, readElanTemplate('mission'));
    for (const [name, text] of Object.entries(bundle.files)) writeFileSync(join(dir, name), text);
    const rights: string[] = [], goals: string[] = [];
    const state = await runGraph(path, { quiet: true, input: { ask: 'ask', context: {}, prior: {} }, deps: { root: join(root, 'state'), inProcessHandlers: {
      'union-unit': createUnionUnitHandler(async (_task, right) => { rights.push(right); return { ok: true, output: JSON.stringify({ answer: 'Choose north', newFacts: ['evidence'], decision: { choice: 'north', evidence: 'better', openDoubt: 'none' } }) }; }),
      'elan-unit': createElanUnitHandler({ start: async (_id, req) => { goals.push(req.goal); return { id: 'letter', done: Promise.resolve({ verdict: 'done', reason: 'written', artifacts: [] }) }; } }),
    } } });
    expect(state.status).toBe('done');
    expect(state.path).toEqual(['debate', 'next', 'done']);
    expect(goals).toEqual(['north']);
    expect(rights.length).toBeGreaterThan(0);
    expect(rights.every(right => right === 'look')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('all six ways enter the shipped scheduler and return an answer or honest open exit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-ways-'));
  try {
    const path = join(root, 'weave.yaml'); writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const dir = join(root, 'elans', 'writer'); mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(draftElanBundle({ id: 'writer', title: 'Writer', soul: 'Write a letter' }, readElanTemplate('mission')).files)) writeFileSync(join(dir, name), text);
    for (const way of ['sequential', 'orchestrator-workers', 'handoff', 'generator-verifier', 'group-chat', 'blackboard']) {
      writeFileSync(path, weave(way)); const goals: string[] = [];
      const state = await runGraph(path, { quiet: true, input: { ask: 'ask', context: {}, prior: {} }, deps: { root: join(root, way), inProcessHandlers: {
        'union-unit': createUnionUnitHandler(async (task) => {
          if (task.taskId === 'one-answer-synthesis') return { ok: true, output: 'One consolidated answer' };
          if (way === 'handoff') return { ok: true, output: JSON.stringify({ done: 'Complete', open: '', result: 'One consolidated answer' }) };
          if (way === 'group-chat') return { ok: true, output: JSON.stringify({ answer: 'north', newFacts: ['evidence'], decision: { choice: 'north', evidence: 'evidence', openDoubt: 'south' } }) };
          if (way === 'blackboard') return { ok: true, output: JSON.stringify({ answer: 'north', shared: [] }) };
          return { ok: true, output: 'One consolidated answer' };
        }),
        'elan-unit': createElanUnitHandler({ start: async (_id, req) => { goals.push(req.goal); return { id: 'letter', done: Promise.resolve({ verdict: 'done', reason: 'written', artifacts: [] }) }; } }),
      } } });
      const result = JSON.parse(String(state.nodes.find(n => n.nodeId === 'debate')?.output));
      const expected = way === 'handoff' ? 'Complete\nOne consolidated answer\nmember-1: Complete' : way === 'group-chat' ? 'north' : 'One consolidated answer';
      expect(state.status).toBe(way === 'generator-verifier' ? 'failed' : 'done');
      expect(result.outcome).toBe(way === 'generator-verifier' ? 'failed' : way === 'handoff' ? 'done' : 'open');
      expect(result.result.answer).toBe(expected);
      expect(goals).toEqual(way === 'generator-verifier' ? [] : [expected]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failed or empty members never take the successful exit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-failure-'));
  try {
    const path = join(root, 'weave.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const dir = join(root, 'elans', 'writer'); mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(draftElanBundle({ id: 'writer', title: 'Writer', soul: 'Write a letter' }, readElanTemplate('mission')).files)) writeFileSync(join(dir, name), text);
    writeFileSync(path, weave('group-chat'));
    for (const outcome of ['failure', 'empty', 'broken'] as const) {
      let started = false;
      const state = await runGraph(path, { quiet: true, input: { ask: 'ask', context: {}, prior: {} }, deps: { root: join(root, outcome), inProcessHandlers: {
        'union-unit': createUnionUnitHandler(async () => ({ ok: outcome !== 'failure', output: outcome === 'broken' ? 'not a debate response' : '' })),
        'elan-unit': createElanUnitHandler({ start: async () => { started = true; return { refused: 'unexpected' }; } }),
      } } });
      expect(state.path).toEqual(['debate', 'failed']);
      expect(started).toBe(false);
      expect(JSON.parse(String(state.nodes[0]?.output)).outcome).toBe('failed');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
