import { expect, setDefaultTimeout, test } from 'bun:test';
setDefaultTimeout(60_000);
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintGraphShape, loadGraphShapePolicy, parseGraphShapePolicy } from './graph-shape.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const policy = loadGraphShapePolicy().policy!;
const branching = `nodes:
  - { node_id: route, kind: cmd, recipe: 'cmd:route' }
  - { node_id: a, kind: cmd, recipe: 'cmd:a' }
  - { node_id: b, kind: cmd, recipe: 'cmd:b' }
edges:
  - { from: route, on: outcome, map: { yes: a, no: b, fail: failed } }
`;

test('branches without a decision are warned, with one are not', () => {
  expect(lintGraphShape(branching, policy).warnings).toEqual([{ code: 'branches-without-decision', nodeId: 'route', message: 'Branching graph has no decision node; expose choices with a decision kind.' }]);
  expect(lintGraphShape(branching.replace('kind: cmd', 'kind: decision'), policy).warnings).toEqual([]);
});

test('fail-only and duplicate destinations are not choices, but fan-out is', () => {
  expect(lintGraphShape(branching.replace('no: b', 'no: a'), policy).warnings).toEqual([]);
  expect(lintGraphShape(branching.replace('map: { yes: a, no: b, fail: failed }', 'branches: { ok: [a, b] }'), policy).warnings[0]?.code).toBe('branches-without-decision');
});

test('deterministic work in an LLM node or recipe is warned, not in cmd', () => {
  const yaml = `nodes:\n  - { node_id: count-files, kind: prompt, recipe: 'cmd:other' }\nedges: []\n`;
  expect(lintGraphShape(yaml, policy).warnings).toEqual([{ code: 'llm-doing-deterministic-work', nodeId: 'count-files', message: 'LLM node appears to perform deterministic work; use code for deterministic steps.' }]);
  expect(lintGraphShape(yaml.replace('kind: prompt', 'kind: cmd'), policy).warnings).toEqual([]);
  expect(lintGraphShape(yaml.replace('count-files', 'work').replace('cmd:other', 'cmd:parse-json'), policy).warnings[0]?.code).toBe('llm-doing-deterministic-work');
});

test('policy loader lists missing keys', () => {
  const result = parseGraphShapePolicy('decision_kinds: [decision]\nllm_kinds: [prompt]\ndeterministic_words: [count]\nmin_branch_targets: 2\n');
  expect(result.policy).toBeUndefined();
  expect(result.errors).toEqual(['terminal_fail_nodes must be a non-empty list of non-empty strings']);
});

test('graph lint CLI reports warnings and errors with appropriate exit status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shape-lint-'));
  try {
    const file = join(dir, 'graph.yaml');
    const run = (...args: string[]) => simCli([`--test=${dir}`, 'graph', 'lint', ...args], { allowPaths: [['graph', 'lint']] });
    writeFileSync(file, branching);
    const json = await run(file, '--json');
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout).warnings[0]).toMatchObject({ code: 'branches-without-decision', nodeId: 'route' });
    const text = await run(file);
    expect(text.exitCode).toBe(0);
    expect(text.stdout.trim().split('\n')).toHaveLength(1);
    expect(text.stdout).toContain('branches-without-decision');
    writeFileSync(file, 'nodes: [broken\n');
    expect((await run(file)).exitCode).toBe(1);
    expect((await run(join(dir, 'missing.yaml'))).exitCode).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
