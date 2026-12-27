// WAIT-REASON lint — literal graphs (independent of repo graphs) across old-form, unshipped Weave, and shipped Weave.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { diffWaitBaseline, lintWaitReasonsYaml, waitKey } from './wait-reason-lint.js';

const graph = (edges: string[], extraNodes: string[] = []): string => ['graph_id: g', 'version: 1', 'entry_node: a', 'terminal_nodes: [done]', 'nodes:',
  '  - { node_id: a, kind: agent, recipe: r, max_visits: 1, contract: { inputs: [ask], tools: read-only, outputs: [doc] } }',
  '  - { node_id: b, kind: agent, recipe: r, max_visits: 1, contract: { inputs: [doc], tools: read-only, outputs: [out] } }',
  '  - { node_id: c, kind: agent, recipe: r, max_visits: 1, contract: { inputs: [unrelated], tools: read-only, outputs: [x] } }',
  '  - { node_id: n, kind: gate, recipe: r, max_visits: 1 }', ...extraNodes,
  '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', 'edges:', ...edges, ''].join('\n');

const weave = (edgeLine: string, extra = ''): string => [
  'apiVersion: elanous.dev/graph/v2',
  'graph: { id: new-weave, version: 1.0.0, layer: flow, purpose: verify wait-reason check }',
  'entry: a',
  'terminal: [done]',
  'nodes:',
  '  - { id: a, type: gate, contract: { inputs: [ask], tools: read-only, outputs: [doc] } }',
  '  - { id: b, type: gate, contract: { inputs: [other], tools: read-only, outputs: [out] }' + extra + ' }',
  '  - { id: done, type: gate }',
  'edges:',
  edgeLine,
  '  - { from: b, to: done }',
  '',
].join('\n');

describe('lintWaitReasonsYaml', () => {
  test('an edge whose successor reads the predecessor output is data flow, not a wait', () => {
    expect(lintWaitReasonsYaml(graph(['  - { from: a, to: b }']))).toEqual([]);
  });
  test('a Weave edge whose successor reads $from in with/input/map is data flow, not a wait', () => {
    expect(lintWaitReasonsYaml(weave('  - { from: a, to: b }', ', with: { prior: "$a.doc" }'), '/tmp/new-weave.yaml')).toEqual([]);
    expect(lintWaitReasonsYaml(weave('  - { from: a, to: b }', ', map: { over: "$a", as: item }'), '/tmp/new-weave.yaml')).toEqual([]);
    // $ab does not match predecessor a
    expect(lintWaitReasonsYaml(weave('  - { from: a, to: b }', ', with: { prior: "$ab.doc" }'), '/tmp/new-weave.yaml').map(waitKey)).toEqual(['new-weave: a -> b']);
  });
  test('a pure wait names both nodes', () => {
    const f = lintWaitReasonsYaml(graph(['  - { from: a, to: c }']));
    expect(f.map(x => [x.code, x.graphId, x.from, x.to])).toEqual([['wait-without-reason', 'g', 'a', 'c']]);
    expect(f[0]!.message).toContain('a → c');
  });
  test('an unshipped Weave graph with a wait without reason is caught, and edge reason: is accepted by lowerGraphV2', () => {
    const missing = weave('  - { from: a, to: b }');
    expect(lintWaitReasonsYaml(missing, '/tmp/new-weave.yaml').map(waitKey)).toEqual(['new-weave: a -> b']);
    const explained = weave("  - { from: a, to: b, reason: 'b must run after a releases the lock' }");
    expect(lintWaitReasonsYaml(explained, '/tmp/new-weave.yaml')).toEqual([]);
    expect(lowerGraphV2(explained).errors).toEqual([]);
  });
  test('a non-empty edge reason (string, or per-destination map) allows the wait; empty/blank does not', () => {
    expect(lintWaitReasonsYaml(graph(["  - { from: a, to: c, reason: 'c must start after a finishes: shared lock' }"]))).toEqual([]);
    expect(lintWaitReasonsYaml(graph(["  - { from: a, on: outcome, map: { ok: c }, reason: { c: 'ordering for the lock' } }"]))).toEqual([]);
    expect(lintWaitReasonsYaml(graph(["  - { from: a, to: c, reason: '   ' }"])).length).toBe(1);
    expect(lintWaitReasonsYaml(graph(["  - { from: a, on: outcome, map: { ok: c, fail: b }, reason: { b: 'irrelevant' } }"])).map(x => x.to)).toEqual(['c']);
  });
  test('no false positives: contract-less ends, self loops and unreadable text are not claims', () => {
    expect(lintWaitReasonsYaml(graph(['  - { from: a, to: n }', '  - { from: n, to: c }', '  - { from: c, to: c }', '  - { from: a, to: done }']))).toEqual([]);
    expect(lintWaitReasonsYaml('not: [a graph')).toEqual([]);
    expect(lintWaitReasonsYaml('schema: x')).toEqual([]);
  });
  test('a shipped Weave (graph/v2) graph is read the same way: both names, and a reason clears it', () => {
    const file = join(import.meta.dir, '../../graphs/default-loop.yaml');
    const source = readFileSync(file, 'utf8');
    const keys = lintWaitReasonsYaml(source, file).map(waitKey);
    expect(keys).toContain('default-loop: gate -> review'); // gate outputs passed/gate_log; review reads diff/review_intent — a wait with no reason
    expect(keys).not.toContain('default-loop: gate -> rework'); // rework reads gate_log — data flows
    const edited = source.replace('  - from: gate\n    on: outcome\n', "  - from: gate\n    on: outcome\n    reason: { review: 'review waits for a green gate on the same diff' }\n");
    expect(edited).not.toBe(source);
    expect(lintWaitReasonsYaml(edited, file).map(waitKey)).not.toContain('default-loop: gate -> review');
  });
});

describe('diffWaitBaseline', () => {
  test('new waits fail, fixed ones are stale', () => {
    const f = lintWaitReasonsYaml(graph(['  - { from: a, to: c }']));
    expect(diffWaitBaseline(f, ['g: a -> c', 'g: old -> gone'])).toEqual({ added: [], stale: ['g: old -> gone'] });
    expect(diffWaitBaseline(f, []).added.length).toBe(1);
  });
});
