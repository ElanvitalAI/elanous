// WAIT-REASON ratchet — every graph in graphs/ and plugins/ with an edge whose successor reads nothing from its predecessor
// must either carry an edge `reason:` or already be held by graphs/policies/wait-reason-baseline.json.
// A new graph (or new wait edge) without `reason:` fails before it lands; fixed waits must leave the baseline.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { diffWaitBaseline, lintWaitReasonsYaml, readWaitBaseline, waitKey } from '../../src/graph-wizard/wait-reason-lint.js';

const REPO = resolve(import.meta.dir, '../..');
const BASELINE_PATH = join(REPO, 'graphs/policies/wait-reason-baseline.json');

function collectGraphYamls(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) collectGraphYamls(p, out);
    else if (/\.ya?ml$/u.test(name)) out.push(p);
  }
  return out;
}

describe('GRAPH-SAYS-WHAT-WAITS-FOR-NOTHING ratchet', () => {
  test('graphs/ and plugins/ add no unexplained wait edge and baseline holds no fixed waits', () => {
    const files = [...collectGraphYamls(join(REPO, 'graphs')), ...collectGraphYamls(join(REPO, 'plugins'))].sort();
    const findings = files.flatMap(file => {
      try { return lintWaitReasonsYaml(readFileSync(file, 'utf8'), file); }
      catch { return []; }
    });
    const { added, stale } = diffWaitBaseline(findings, readWaitBaseline(BASELINE_PATH));
    expect(added.map(f => `${waitKey(f)}: ${f.message}`)).toEqual([]);
    expect(stale).toEqual([]);
  }, 60_000);

  test('a new graph with an unreasoned wait is caught against the baseline, and an edge reason clears it', () => {
    const baseline = readWaitBaseline(BASELINE_PATH);
    const newGraph = [
      'apiVersion: elanous.dev/graph/v2',
      'graph: { id: brand-new-graph, version: 1.0.0, layer: flow, purpose: check wait }',
      'entry: step1',
      'terminal: [done]',
      'nodes:',
      '  - { id: step1, type: gate, contract: { inputs: [ask], tools: read-only, outputs: [a] } }',
      '  - { id: step2, type: gate, contract: { inputs: [b], tools: read-only, outputs: [c] } }',
      '  - { id: done, type: gate }',
      'edges:',
      '  - { from: step1, to: step2 }',
      '  - { from: step2, to: done }',
      '',
    ].join('\n');
    const unexplained = diffWaitBaseline(lintWaitReasonsYaml(newGraph, '/tmp/brand-new-graph.yaml'), baseline);
    expect(unexplained.added.map(waitKey)).toEqual(['brand-new-graph: step1 -> step2']);

    const explained = newGraph.replace('  - { from: step1, to: step2 }', "  - { from: step1, to: step2, reason: 'step2 waits for step1 side effect' }");
    expect(diffWaitBaseline(lintWaitReasonsYaml(explained, '/tmp/brand-new-graph.yaml'), baseline).added).toEqual([]);
  });
});
