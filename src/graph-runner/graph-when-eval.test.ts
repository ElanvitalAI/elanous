// GRAPH-WHEN-EVAL — runGraph evaluates `when` on outgoing edges (declared order · first true wins · else the
// unconditional default edge). Expected routes below are literal node ids, never derived from product code.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph, selectNextEdge, graphWhenConditionState } from './runner.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import type { GraphEdgeSpec } from '../self-implement/graph-yaml.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function writeGraph(edges: readonly string[], options: { decideOutputs?: string } = {}): { root: string; graph: string } {
  const root = mkdtempSync(join(tmpdir(), 'graph-when-eval-'));
  roots.push(root);
  writeFileSync(join(root, 'recipes.yaml'), 'decide:\n  command: decide\nyes:\n  command: yes-branch\nno:\n  command: no-branch\nretry:\n  command: retry-branch\n');
  const graph = join(root, 'graph.yaml');
  writeFileSync(graph, [
    'graph_id: when-eval', 'version: 1', 'entry_node: decide', 'terminal_nodes: [done, failed]', 'nodes:',
    `  - { node_id: decide, kind: agent, recipe: "cmd:decide", max_visits: 1, contract: { inputs: [], tools: none, outputs: [${options.decideOutputs ?? 'score'}] } }`,
    '  - { node_id: yes, kind: agent, recipe: "cmd:yes", max_visits: 1 }',
    '  - { node_id: no, kind: agent, recipe: "cmd:no", max_visits: 1 }',
    '  - { node_id: retry, kind: agent, recipe: "cmd:retry", max_visits: 1 }',
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:', ...edges.map((edge) => `  - ${edge}`),
    '  - { from: yes, to: done }', '  - { from: no, to: done }', '  - { from: retry, to: done }', '',
  ].join('\n'));
  return { root, graph };
}

function bash(decideStdout: string, calls: string[], decideExit = 0) {
  return async (command: string) => {
    calls.push(command);
    return command === 'decide' ? { stdout: decideStdout, stderr: '', exitCode: decideExit } : { stdout: '', stderr: '', exitCode: 0 };
  };
}

const IF_ELSE = ['{ from: decide, to: yes, when: "score >= 50" }', '{ from: decide, to: no }'];

test('if/else: a true `when` takes its edge', async () => {
  const { root, graph } = writeGraph(IF_ELSE);
  const calls: string[] = [];
  const run = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":70}', calls) } });
  expect(run.status).toBe('done');
  expect(run.path).toEqual(['decide', 'yes', 'done']);
  expect(calls).toEqual(['decide', 'yes-branch']);
});

test('if/else: a false `when` takes the unconditional default edge (not the first declared edge)', async () => {
  const { root, graph } = writeGraph(IF_ELSE);
  const calls: string[] = [];
  const run = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":20}', calls) } });
  expect(run.status).toBe('done');
  expect(run.path).toEqual(['decide', 'no', 'done']);
  expect(calls).toEqual(['decide', 'no-branch']);
});

test('several `when` edges: the first true one in declared order wins', async () => {
  const { root, graph } = writeGraph([
    '{ from: decide, to: retry, when: "score >= 90" }',
    '{ from: decide, to: yes, when: "score >= 50" }',
    '{ from: decide, to: no, when: "score >= 10" }',
    '{ from: decide, to: failed }',
  ]);
  const high = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":95}', []) } });
  expect(high.path).toEqual(['decide', 'retry', 'done']);
  const mid = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":60}', []) } });
  expect(mid.path).toEqual(['decide', 'yes', 'done']);
  const low = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":15}', []) } });
  expect(low.path).toEqual(['decide', 'no', 'done']);
});

test('a run input key is readable by `when`', async () => {
  const { root, graph } = writeGraph(['{ from: decide, to: yes, when: "lane == fast" }', '{ from: decide, to: no }']);
  const fast = await runGraph(graph, { quiet: true, input: { lane: 'fast' }, deps: { root, runBash: bash('{"score":1}', []) } });
  expect(fast.path).toEqual(['decide', 'yes', 'done']);
  const slow = await runGraph(graph, { quiet: true, input: { lane: 'slow' }, deps: { root, runBash: bash('{"score":1}', []) } });
  expect(slow.path).toEqual(['decide', 'no', 'done']);
});

test('an output field the previous node did not declare in its contract is not readable', async () => {
  const { root, graph } = writeGraph(['{ from: decide, to: yes, when: "secret == 1" }', '{ from: decide, to: no }']);
  const run = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":1,"secret":1}', []) } });
  expect(run.path).toEqual(['decide', 'no', 'done']);
});

test('a failed node never takes a `when` edge — the default edge keeps the static-edge failure stop', async () => {
  const { root, graph } = writeGraph(IF_ELSE);
  const calls: string[] = [];
  const run = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":70}', calls, 1) } });
  expect(run.status).toBe('failed');
  expect(run.path).toEqual(['decide']);
  expect(calls).toEqual(['decide']);
});

test('`on: outcome` map as the default edge keeps its outcome semantics when no `when` holds', async () => {
  const { root, graph } = writeGraph([
    '{ from: decide, to: yes, when: "score >= 50" }',
    '{ from: decide, on: outcome, map: { ok: no, again: retry, fail: failed } }',
  ]);
  const named = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":20,"outcome":"again"}', []) } });
  expect(named.path).toEqual(['decide', 'retry', 'done']);
  const plain = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":20}', []) } });
  expect(plain.path).toEqual(['decide', 'no', 'done']);
  const taken = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":80,"outcome":"again"}', []) } });
  expect(taken.path).toEqual(['decide', 'yes', 'done']);
});

test('a graph with only an outcome map routes exactly as before and records no edge choice', async () => {
  const { root, graph } = writeGraph(['{ from: decide, on: outcome, map: { ok: yes, again: retry, fail: failed } }']);
  const ok = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":1}', []) } });
  expect(ok.path).toEqual(['decide', 'yes', 'done']);
  const again = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"outcome":"again"}', []) } });
  expect(again.path).toEqual(['decide', 'retry', 'done']);
  const failed = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('', [], 1) } });
  expect(failed.path).toEqual(['decide', 'failed']);
  const saved = JSON.parse(readFileSync(ok.statePath, 'utf8')) as Record<string, unknown>;
  expect(saved.edgeChoices).toBeUndefined();
});

test('the run ledger records the chosen edge and every evaluated condition', async () => {
  const { root, graph } = writeGraph([
    '{ from: decide, to: retry, when: "score >= 90" }',
    '{ from: decide, to: yes, when: "score >= 50" }',
    '{ from: decide, to: no }',
  ]);
  const run = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"score":60}', []) } });
  const saved = JSON.parse(readFileSync(run.statePath, 'utf8')) as { edgeChoices?: unknown };
  expect(saved.edgeChoices).toEqual([{
    from: 'decide', visit: 1, to: 'yes', via: 'when', condition: 'score >= 50',
    checked: [
      { when: 'score >= 90', to: 'retry', verdict: 'does-not-apply' },
      { when: 'score >= 50', to: 'yes', verdict: 'applies' },
    ],
  }]);
  const fallback = await runGraph(graph, { quiet: true, deps: { root, runBash: bash('{"other":1}', []) } });
  const savedFallback = JSON.parse(readFileSync(fallback.statePath, 'utf8')) as { edgeChoices?: unknown };
  expect(fallback.path).toEqual(['decide', 'no', 'done']);
  expect(savedFallback.edgeChoices).toEqual([{
    from: 'decide', visit: 1, to: 'no', via: 'default',
    checked: [
      { when: 'score >= 90', to: 'retry', verdict: 'key-absent' },
      { when: 'score >= 50', to: 'yes', verdict: 'key-absent' },
    ],
  }]);
});

// ── selector unit: the shapes the YAML parser refuses can still reach the runner through programmatic edges ──

const WHEN_ONLY: readonly GraphEdgeSpec[] = [
  { from: 'x', to: 'a', when: 'score >= 50' },
  { from: 'x', to: 'b', when: 'lane == fast' },
];

test('no default edge and no true condition is an explicit no-route, not a silent first edge', () => {
  expect(selectNextEdge(WHEN_ONLY, 'x', 'ok', undefined, { score: 10, lane: 'slow' })).toEqual({
    to: undefined, via: 'no-route',
    checked: [
      { when: 'score >= 50', to: 'a', verdict: 'does-not-apply' },
      { when: 'lane == fast', to: 'b', verdict: 'does-not-apply' },
    ],
  });
  expect(selectNextEdge(WHEN_ONLY, 'x', 'ok', undefined, { score: 10, lane: 'fast' }).to).toBe('b');
});

test('a failed node with only when edges stops without a routing-hole verdict', () => {
  expect(selectNextEdge(WHEN_ONLY, 'x', 'fail', undefined, { score: 99 })).toEqual({ to: undefined, via: 'edge', checked: [] });
});

test('a condition the evaluator cannot compare is explicit, never folded to false', () => {
  const edges: GraphEdgeSpec[] = [{ from: 'x', to: 'a', when: 'tier >= gold' }, { from: 'x', to: 'b' }];
  expect(selectNextEdge(edges, 'x', 'ok', undefined, { tier: 'silver' })).toEqual({
    to: undefined, via: 'unevaluable', condition: 'tier >= gold',
    checked: [{ when: 'tier >= gold', to: 'a', verdict: 'unparseable' }],
  });
});

test('a node without when edges keeps the first-edge rule and its outcome map', () => {
  const edges: GraphEdgeSpec[] = [{ from: 'x', on: 'outcome', map: { ok: 'a', fail: 'f', again: 'r' } }, { from: 'x', to: 'ignored' }];
  expect(selectNextEdge(edges, 'x', 'ok')).toEqual({ to: 'a', via: 'edge', checked: [] });
  expect(selectNextEdge(edges, 'x', 'ok', 'again')).toEqual({ to: 'r', via: 'edge', checked: [] });
  expect(selectNextEdge(edges, 'x', 'fail')).toEqual({ to: 'f', via: 'edge', checked: [] });
});

test('condition state = scalar run input keys plus declared contract outputs (declared output shadows input)', () => {
  const state = graphWhenConditionState({ lane: 'fast', score: 1, nested: { a: 1 } },
    { contract: { inputs: [], tools: 'none', outputs: ['score', 'missing'] } }, { score: 70, secret: 1 });
  expect({ ...state }).toEqual({ lane: 'fast', score: 70 });
  expect({ ...graphWhenConditionState(undefined, undefined, { score: 70 }) }).toEqual({});
});

test('the YAML parser still refuses a when edge without an unconditional default', () => {
  const parsed = parseGraphTemplateYaml([
    'graph_id: no-default', 'version: 1', 'entry_node: x', 'terminal_nodes: [done]', 'nodes:',
    '  - { node_id: x, kind: agent, recipe: none, max_visits: 1 }',
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    'edges:', '  - { from: x, to: done, when: "score >= 1" }', '',
  ].join('\n'), 'no-default.yaml');
  expect(parsed.errors.map((issue) => issue.message)).toContain('when 간선에는 모호·미관측 때 탈 무조건 기본 간선이 필요하다');
});
