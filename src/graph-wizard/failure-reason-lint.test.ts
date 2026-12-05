// FAILURE-REASON lint (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04): a node that routes to a failure terminal must be able to say why.
// Literal policies and graphs here (independent of graphs/policies/failure-reason.yaml) ⊕ one scan of the repo's graphs/ directory.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import { lintFailureReasons, lintFailureReasonsYaml, loadFailureReasonPolicy, parseFailureReasonPolicy, type FailureReasonPolicy } from './failure-reason-lint.js';

const POLICY: FailureReasonPolicy = { failure_terminals: ['failed'], reason_kinds: ['subgraph'], reason_kind_prefixes: ['kit:'], reason_fields: ['contract', 'why'] };
const graph = (nodes: string[], edges: string[]): string => ['graph_id: g', 'version: 1', 'entry_node: a', 'terminal_nodes: [done, failed]', 'nodes:', ...nodes,
  '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }', 'edges:', ...edges, ''].join('\n');

describe('lintFailureReasons', () => {
  test('a recipe-less gate that routes to failed is a finding (nothing can record why)', () => {
    const f = lintFailureReasonsYaml(graph(['  - { node_id: a, kind: gate, recipe: none, max_visits: 1 }'], ['  - { from: a, on: outcome, map: { ok: done, fail: failed } }']), POLICY);
    expect(f.map(x => [x.code, x.nodeId, x.to])).toEqual([['failure-without-reason', 'a', 'failed']]);
  });
  test('reason sources pass: a command recipe · a reason kind · a reason field · a fan-out join target · a `why:`', () => {
    for (const node of [
      "  - { node_id: a, kind: observe, recipe: 'cmd:collect', max_visits: 1 }",
      '  - { node_id: a, kind: subgraph, recipe: none, max_visits: 1 }',
      "  - { node_id: a, kind: 'kit:brain-supply', recipe: none, max_visits: 1 }",
      '  - { node_id: a, kind: observe, recipe: none, max_visits: 1, contract: { inputs: [x], outputs: [y] } }',
      "  - { node_id: a, kind: gate, recipe: none, max_visits: 1, why: 'the join names the failed branches' }",
    ]) expect(lintFailureReasonsYaml(graph([node], ['  - { from: a, on: outcome, map: { ok: done, fail: failed } }']), POLICY)).toEqual([]);
    const joined = graph(['  - { node_id: a, kind: gate, recipe: none, max_visits: 1 }', "  - { node_id: b, kind: agent, recipe: 'cmd:b', max_visits: 1 }"],
      ['  - { from: b, on: always, to: a, join: a }', '  - { from: a, on: outcome, map: { ok: done, error: failed } }']);
    expect(lintFailureReasonsYaml(joined, POLICY)).toEqual([]);
  });
  test('a graph without a failure terminal, or a non-graph document, has nothing to say', () => {
    expect(lintFailureReasons({ nodes: [{ node_id: 'a', kind: 'gate', recipe: 'none' }], edges: [{ from: 'a', map: { ok: 'done' } }], terminal_nodes: ['done'] }, POLICY)).toEqual([]);
    expect(lintFailureReasons({ schema: 'x' }, POLICY)).toEqual([]);
  });
  test('the policy is fail-closed: a missing list is an error, never «lint off»', () => {
    expect(parseFailureReasonPolicy("failure_terminals: [failed]\nreason_kinds: [subgraph]\nreason_kind_prefixes: ['kit:']\n").errors).toEqual(['reason_fields must be a non-empty list of non-empty strings']);
  });
});

describe('graphs/ (the repo) — no failure path without a reason source', () => {
  test('every graph YAML under graphs/ passes the failure-reason lint', () => {
    const loaded = loadFailureReasonPolicy();
    expect(loaded.errors).toEqual([]);
    const root = join(import.meta.dir, '../../graphs');
    const files: string[] = [];
    const walk = (dir: string): void => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.yaml')) files.push(p); } };
    walk(root);
    expect(files.some(f => f.endsWith('landing-heal.yaml'))).toBe(true); // the scan saw the graph this lint was born from
    const findings: string[] = [];
    for (const file of files) {
      let doc: unknown;
      try { doc = parse(readFileSync(file, 'utf8')); } catch { continue; } // graphs-dir-must-parse owns parse errors
      for (const f of lintFailureReasons(doc, loaded.policy!)) findings.push(`${relative(root, file)}: ${f.nodeId} → ${f.to}`);
    }
    expect(findings).toEqual([]);
  });
});
