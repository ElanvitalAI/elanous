// GRAPH-DECISION-NODE-EXEC — runGraph evaluates `kind: decision` nodes (before: parsed, never called). Expected routes and
// choices are literals, never derived from product code.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from './runner.js';
import { decisionRuleInput, executeDecisionNodeStep } from './decision-node.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function writeGraph(decision: string): { root: string; graph: string } {
  const root = mkdtempSync(join(tmpdir(), 'decision-exec-'));
  roots.push(root);
  writeFileSync(join(root, 'recipes.yaml'), 'work:\n  command: work\n');
  const graph = join(root, 'graph.yaml');
  writeFileSync(graph, [
    'graph_id: decision-exec', 'version: 1', 'entry_node: work', 'terminal_nodes: [done, failed]', 'nodes:',
    '  - { node_id: work, kind: agent, recipe: "cmd:work", max_visits: 3 }', // 출처: #42357 literal fixture
    `  - { node_id: route, kind: decision, recipe: none, max_visits: 3, decision: ${decision} }`, // 출처: #42357 literal fixture
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', // 출처: #42357 literal fixture
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }', // 출처: #42357 literal fixture
    'edges:',
    '  - { from: work, on: outcome, map: { ok: route, fail: failed } }',
    '  - { from: route, on: outcome, map: { again: work, finish: done, failed: failed, hitl: failed } }', '',
  ].join('\n'));
  return { root, graph };
}

const RULE = '{ mode: rule, choices: [again, finish], rules: [{ when: "visits_work >= 2", choice: finish }, { when: "exit == incomplete", choice: again }], default_choice: finish }';

describe('runGraph executes decision nodes', () => {
  test('a rule decision loops back once, then finishes — the choice is the edge outcome', async () => {
    const { root, graph } = writeGraph(RULE);
    const calls: string[] = [];
    const run = await runGraph(graph, { quiet: true, deps: { root, runBash: async (command: string) => { calls.push(command); return { stdout: '{"exit":"incomplete"}', stderr: '', exitCode: 0 }; } } });
    expect(run.status).toBe('done');
    expect(run.path).toEqual(['work', 'route', 'work', 'route', 'done']);
    expect(calls).toEqual(['work', 'work']);
    const routes = run.nodes.filter((n) => n.nodeId === 'route');
    expect(routes.map((n) => n.executed)).toEqual([true, true]);
    expect(routes.map((n) => JSON.parse(String(n.output ?? '{}')).choice)).toEqual(['again', 'finish']);
  });

  test('an llm decision uses the run LLM and routes on its choice', async () => {
    const { root, graph } = writeGraph('{ mode: llm, choices: [again, finish], prompt: "Is the work complete?" }');
    const prompts: string[] = [];
    const run = await runGraph(graph, { quiet: true, deps: { root,
      runBash: async () => ({ stdout: '{"exit":"done"}', stderr: '', exitCode: 0 }),
      callLLM: async (prompt: string) => { prompts.push(prompt); return '{"choice":"finish","rationale":"complete","confidence":0.9}'; } } });
    expect(run.status).toBe('done');
    expect(run.path).toEqual(['work', 'route', 'done']);
    expect(prompts.length).toBe(1);
    expect(prompts[0]).toContain('Is the work complete?');
  });

  test('dry-run keeps today\'s behaviour: the decision node is not executed', async () => {
    const { root, graph } = writeGraph(RULE);
    const run = await runGraph(graph, { quiet: true, dryRun: true, deps: { root } });
    const route = run.nodes.find((n) => n.nodeId === 'route');
    expect(route?.executed).toBe(false);
  });
});

describe('executeDecisionNodeStep', () => {
  const outputs = { work: { exit: 'incomplete' } };
  test('first matching rule wins · no rule → default choice · unparseable rule → failed outcome', async () => {
    const spec = { mode: 'rule' as const, choices: ['again', 'finish'], rules: [{ when: 'exit == incomplete', choice: 'again' }], defaultChoice: 'finish' };
    const hit = await executeDecisionNodeStep({ spec, graphInput: {}, outputs, visits: { work: 1 }, previousNodeId: 'work' });
    expect(JSON.parse(hit.output)).toMatchObject({ outcome: 'again', choice: 'again', mode: 'rule' });
    const miss = await executeDecisionNodeStep({ spec, graphInput: {}, outputs: { work: { exit: 'done' } }, visits: { work: 1 }, previousNodeId: 'work' });
    expect(JSON.parse(miss.output)).toMatchObject({ outcome: 'finish', choice: 'finish' });
    const bad = await executeDecisionNodeStep({ spec: { ...spec, rules: [{ when: 'exit is incomplete', choice: 'again' }] }, graphInput: {}, outputs, visits: {} });
    expect(bad.ok).toBe(false);
    expect(JSON.parse(bad.output).outcome).toBe('failed');
  });

  test('llm: low confidence → hitl outcome · no LLM → not ok with a clear error', async () => {
    const spec = { mode: 'llm' as const, choices: ['fast', 'deep'], minConfidence: 0.8 }; // 출처: #42357 literal fixture
    const low = await executeDecisionNodeStep({ spec, graphInput: {}, outputs, visits: {}, callLLM: async () => '{"choice":"deep","rationale":"r","confidence":0.3}' });
    expect(JSON.parse(low.output).outcome).toBe('hitl');
    const none = await executeDecisionNodeStep({ spec, graphInput: {}, outputs, visits: {} });
    expect(none.ok).toBe(false);
    expect(none.error).toBe('decision node requires an injected LLM (deps.callLLM)');
  });

  test('rule input keys are flat words', () => {
    expect(decisionRuleInput({ tier: 'high' }, { 'build-step': { exit: 'ok', n: 2, nested: { x: 1 } } }, { 'build-step': 3 }, 'build-step')).toEqual({
      exit: 'ok', n: 2, input_tier: 'high', build_step_exit: 'ok', build_step_n: 2, visits_build_step: 3,
    });
    expect(decisionRuleInput({}, { work: { outcome: 'ok', result: { exit: 'incomplete' } } }, { work: 1 }, 'work')).toEqual({
      outcome: 'ok', exit: 'incomplete', work_outcome: 'ok', work_exit: 'incomplete', visits_work: 1,
    });
  });
});
