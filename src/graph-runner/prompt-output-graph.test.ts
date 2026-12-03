import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from './runner.js';

// GRAPH-LLM-JSON-OUTPUT PR-2: the real runner — a prompt recipe's `output` spec, its retry, and the `outcome` edges read.
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function graphWith(node: string, map: string, recipes: string): { graph: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'graph-json-output-'));
  dirs.push(root);
  writeFileSync(join(root, 'recipes.yaml'), recipes);
  const graph = join(root, 'graph.yaml');
  writeFileSync(graph, `graph_id: json-output\nversion: 1\nentry_node: judge\nterminal_nodes: [done, failed]\nnodes:\n`
    + `  - ${node}\n  - { node_id: done, kind: gate, max_visits: 1 }\n  - { node_id: rejected, kind: gate, max_visits: 1 }\n`
    + `  - { node_id: failed, kind: gate, max_visits: 1 }\nedges:\n  - from: judge\n    on: outcome\n    map: ${map}\n  - from: rejected\n    to: failed\n`);
  return { graph, root };
}
const promptNode = "{ node_id: judge, kind: prompt, recipe: 'prompt:judge', max_visits: 1 }";
const judgeRecipe = (output: string) => `judge:\n  prompt: 'Judge $ARGUMENTS'\n  output: ${output}\n`;
const noBash = async () => { throw new Error('prompt must not run bash'); };

test('a prompt with an output spec retries a prose reply, stores the JSON, and routes on its outcome', async () => {
  const { graph, root } = graphWith(promptNode, '{ approve: done, reject: rejected, ok: done, fail: failed }',
    judgeRecipe('{ fields: { verdict: [approve, reject], reason: string }, outcome: verdict, retries: 1 }'));
  const replies = ['Looks risky to me.', '{"verdict":"reject","reason":"no tests"}'];
  const prompts: string[] = [];
  const state = await runGraph(graph, { input: 'PR 1', deps: { root, runBash: noBash, callLLM: async (text) => { prompts.push(text); return replies.shift()!; } } });
  expect(state.path).toEqual(['judge', 'rejected', 'failed']);
  expect(state.nodes[0]).toMatchObject({ nodeId: 'judge', ok: true, output: '{"verdict":"reject","reason":"no tests","outcome":"reject"}' });
  expect(prompts.map((text) => text.split('\n\n')[1])).toEqual([
    'Reply with only one JSON object: { "verdict": "approve" | "reject", "reason": string }.',
    'Your previous reply was not usable: no JSON object in the reply. Reply with only one JSON object: { "verdict": "approve" | "reject", "reason": string }.',
  ]);
});

test('a reply that never meets the spec fails the node with the reason and takes the fail edge', async () => {
  const { graph, root } = graphWith(promptNode, '{ approve: done, ok: done, fail: failed }',
    judgeRecipe('{ fields: { verdict: [approve, reject] }, outcome: verdict, retries: 0 }'));
  const state = await runGraph(graph, { input: 'PR 2', deps: { root, runBash: noBash, callLLM: async () => '{"verdict":"maybe"}' } });
  expect(state.path).toEqual(['judge', 'failed']);
  expect(state.nodes[0]).toMatchObject({ ok: false, output: '{"attempts":1}',
    error: 'output schema not met after 1 attempts: field verdict must be one of approve|reject' });
});

test('a malformed output spec refuses the recipe before anything runs', async () => {
  const { graph, root } = graphWith(promptNode, '{ ok: done, fail: failed }', judgeRecipe('{ fields: { verdict: string }, outcome: verdict }'));
  await expect(runGraph(graph, { input: 'x', deps: { root, runBash: noBash, callLLM: async () => '{}' } }))
    .rejects.toThrow('invalid recipe: judge: output.outcome must be an enum (list) field');
});

test('classify: the class becomes the outcome only where the edge maps it; ok/fail maps keep the exit outcome', async () => {
  const classifyNode = "{ node_id: judge, kind: classify, recipe: 'none', max_visits: 1 }";
  const input = { arguments: 'login page is blank', classify: { input: '$ARGUMENTS', classes: ['bug', 'feature'] } };
  const deps = (root: string) => ({ root, runBash: noBash, callLLM: async () => 'bug' });
  const mapped = graphWith(classifyNode, '{ bug: rejected, ok: done, fail: failed }', '{}\n');
  const routed = await runGraph(mapped.graph, { input, deps: deps(mapped.root) });
  expect([routed.path, JSON.parse(String(routed.nodes[0]?.output)).outcome]).toEqual([['judge', 'rejected', 'failed'], 'bug']);
  const plain = graphWith(classifyNode, '{ ok: done, fail: failed }', '{}\n');
  const unchanged = await runGraph(plain.graph, { input, deps: deps(plain.root) });
  expect([unchanged.path, JSON.parse(String(unchanged.nodes[0]?.output)).outcome]).toEqual([['judge', 'done'], undefined]);
});

const structuredClassifyNode = "{ node_id: judge, kind: classify, recipe: 'none', max_visits: 1, contract: { output_schema: { type: object, properties: { verdict: { type: string }, reason: { type: string } }, required: [verdict, reason] } } }";
const classifyInput = { arguments: 'broken login', classify: { input: '$ARGUMENTS', classes: ['bug', 'feature'], retries: 3, retryDelayMs: 0 } };

test('classify JSON schema: a valid object routes and stores the validated object', async () => {
  const { graph, root } = graphWith(structuredClassifyNode, '{ bug: done, ok: done, fail: failed }', '{}\n');
  let calls = 0;
  const state = await runGraph(graph, { input: classifyInput, deps: { root, runBash: noBash, callLLM: async () => { calls++; return '{"verdict":"bug","reason":"blank"}'; } } });
  expect(calls).toBe(1);
  expect(state.path).toEqual(['judge', 'done']);
  expect(JSON.parse(String(state.nodes[0]?.output))).toMatchObject({ structured: { verdict: 'bug', reason: 'blank' }, outcome: 'bug' });
});

test('classify JSON schema: a schema violation is explained and repaired once', async () => {
  const { graph, root } = graphWith(structuredClassifyNode, '{ bug: done, ok: done, fail: failed }', '{}\n');
  const prompts: string[] = [];
  const replies = ['{"verdict":"bug"}', '{"verdict":"bug","reason":"blank"}'];
  const state = await runGraph(graph, { input: classifyInput, deps: { root, runBash: noBash, callLLM: async (prompt) => { prompts.push(prompt); return replies.shift()!; } } });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('violates output schema');
  expect(prompts[1]).toContain('reason');
  expect(state.nodes[0]?.ok).toBe(true);
});

test('classify JSON schema: two invalid replies fail and never use configured legacy retries', async () => {
  const { graph, root } = graphWith(structuredClassifyNode, '{ bug: done, ok: done, fail: failed }', '{}\n');
  const prompts: string[] = [];
  const state = await runGraph(graph, { input: classifyInput, deps: { root, runBash: noBash, callLLM: async (prompt) => { prompts.push(prompt); return 'not json'; } } });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('reply is not valid JSON');
  expect(state.path).toEqual(['judge', 'failed']);
  expect(state.nodes[0]).toMatchObject({ ok: false, error: 'output schema not met after 2 attempts: reply is not valid JSON' });
});

test('classify rejects invalid schema declarations before model invocation', async () => {
  const { graph, root } = graphWith("{ node_id: judge, kind: classify, recipe: 'none', max_visits: 1, contract: { output_schema: { type: string } } }", '{ ok: done, fail: failed }', '{}\n');
  let calls = 0;
  await expect(runGraph(graph, { input: classifyInput, deps: { root, runBash: noBash, callLLM: async () => { calls++; return 'bug'; } } })).rejects.toThrow('classify output_schema must be an object JSON Schema subset');
  expect(calls).toBe(0);
});

test('classify JSON schema: unsupported verdict is retried with the valid choices', async () => {
  const { graph, root } = graphWith(structuredClassifyNode, '{ bug: done, feature: done, ok: done, fail: failed }', '{}\n');
  const prompts: string[] = [];
  const replies = ['{"verdict":"other","reason":"unknown"}', '{"verdict":"feature","reason":"new"}'];
  const state = await runGraph(graph, { input: classifyInput, deps: { root, runBash: noBash, callLLM: async (prompt) => { prompts.push(prompt); return replies.shift()!; } } });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('field verdict must be one of bug|feature');
  expect(JSON.parse(String(state.nodes[0]?.output))).toMatchObject({ outcome: 'feature' });
});

test('agent prompt recipes are not currently resolved as prompt nodes', async () => {
  const node = "{ node_id: judge, kind: agent, recipe: 'prompt:judge', max_visits: 1 }";
  const { graph, root } = graphWith(node, '{ ok: done, fail: failed }',
    judgeRecipe('{ fields: { verdict: [approve, reject], reason: string }, outcome: verdict, retries: 1 }'));
  await expect(runGraph(graph, { input: 'review', deps: { root, runBash: noBash, callLLM: async () => '{}' } }))
    .rejects.toThrow('unknown command recipe for judge: prompt:judge');
});

const agentSchemaNode = "{ node_id: judge, kind: agent, recipe: 'cmd:judge', max_visits: 1, contract: { output_schema: { type: object, properties: { outcome: { type: string }, reason: { type: string } }, required: [outcome, reason] } } }";

test('agent schema mismatch executes a side-effecting command once and never exposes its outcome', async () => {
  const { graph, root } = graphWith(agentSchemaNode, '{ approve: done, ok: done, fail: failed }', 'judge:\n  command: increment\n');
  let counter = 0;
  const state = await runGraph(graph, { input: 'x', deps: { root, runBash: async () => {
    counter++; return { stdout: '{"outcome":"approve","reason":42,"secret":"do-not-leak"}', stderr: '', exitCode: 0 };
  } } });
  expect(counter).toBe(1);
  expect(state.path).toEqual(['judge', 'failed']);
  expect(state.nodes[0]).toMatchObject({ ok: false, exit: 1, output: '{"attempts":1}', error: 'output schema not met after 1 attempts: JSON violates output schema' });
  expect(JSON.stringify(state.nodes[0])).not.toContain('do-not-leak');
  expect(JSON.stringify(state.nodes[0])).not.toContain('approve');
});

test('agent schema validates final JSON and routes a valid outcome', async () => {
  const { graph, root } = graphWith(agentSchemaNode, '{ approve: done, ok: done, fail: failed }', 'judge:\n  command: increment\n');
  let counter = 0;
  const state = await runGraph(graph, { input: 'x', deps: { root, runBash: async () => {
    counter++; return { stdout: '{"outcome":"approve","reason":"valid"}', stderr: '', exitCode: 0 };
  } } });
  expect(counter).toBe(1);
  expect(state.path).toEqual(['judge', 'done']);
  expect(state.nodes[0]).toMatchObject({ ok: true, output: '{"outcome":"approve","reason":"valid"}' });
});

test('agent invalid JSON and nonzero command cannot route or leak partial output', async () => {
  for (const [stdout, exitCode] of [['not-json', 0], ['{"outcome":"approve","reason":"partial"}', 1]] as const) {
    const { graph, root } = graphWith(agentSchemaNode, '{ approve: done, ok: done, fail: failed }', 'judge:\n  command: increment\n');
    let calls = 0;
    const state = await runGraph(graph, { input: 'x', deps: { root, runBash: async () => { calls++; return { stdout, stderr: '', exitCode }; } } });
    expect(calls).toBe(1);
    expect(state.path).toEqual(['judge', 'failed']);
    expect(state.nodes[0]).toMatchObject({ ok: false, output: '{"attempts":1}' });
    expect(JSON.stringify(state.nodes[0])).not.toContain('approve');
    if (!exitCode) expect(state.nodes[0]?.error).toContain('reply is not valid JSON');
  }
});

// The agent command has no correction channel: schema retries are deliberately unsupported.
test('real side-effect command runs exactly once when its output violates the schema', async () => {
  const { graph, root } = graphWith(agentSchemaNode, '{ approve: done, ok: done, fail: failed }', 'judge:\n  command: placeholder\n');
  const counter = join(root, 'counter');
  writeFileSync(join(root, 'recipes.yaml'), `judge:\n  command: |\n    printf x >> "${counter}"\n    printf '{"outcome":"approve","reason":42}'\n`);
  const state = await runGraph(graph, { input: 'x', deps: { root, runBash: async (command) => {
    const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' });
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.status ?? 1 };
  } } });
  expect(readFileSync(counter, 'utf8')).toBe('x');
  expect(state.path).toEqual(['judge', 'failed']);
  expect(state.nodes[0]).toMatchObject({ ok: false, output: '{"attempts":1}' });
});
