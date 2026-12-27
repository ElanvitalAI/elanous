import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseGraphTemplateYaml, type GraphNodeSpec } from '../self-implement/graph-yaml.js';
import { dangerKind, gradeReachable } from './approval-grade.js';
import { loadApprovalGradePolicy, repositoryGraphFile } from './approval-grade-policy.js';
import { recipesFor, resolveNodeRecipe } from './runner/handler-call.js';
import { oldFormText } from '../graph-v2/graph-document.js';
import { weaveFromOldForm } from '../graph-v2/from-old-form.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';

const policy = loadApprovalGradePolicy(
  fileURLToPath(new URL('../../graphs/policies/approval-grade.yaml', import.meta.url)),
  fileURLToPath(new URL('../../graphs/policies/errand-autonomy.yaml', import.meta.url)),
);
const once = { maxVisits: 1 }; // 출처: #53020 — each step runs once, as in graphs/lecture/lecture-note.yaml; the grade does not read this number
test('word boundaries and missing policy fail closed', () => {
  expect(dangerKind(policy, 'display')).toBeUndefined();
  expect(dangerKind(policy, 'please pay')).toBe('payment');
  expect(dangerKind(loadApprovalGradePolicy('/missing/approval-grade.yaml'), 'hello')).toBe('policy-unavailable');
});

test.each([['node scripts/sendMail.ts', 'send'], ['charge_card', 'payment'], ['rm -rf out', 'deletion'], ['초안을 보내기', 'send'], ['경비 결재', 'signoff'],
  ['format the form', undefined], ['drawing', undefined]])('%s', (text, kind) => {
  expect(dangerKind(policy, text)).toBe(kind as string);
});

test('danger in a node input, a secret binding or an event subscriber counts', () => {
  const ask: GraphNodeSpec = { nodeId: 'ask', kind: 'hitl', recipe: 'approval:ask', ...once };
  const step: GraphNodeSpec = { nodeId: 'step', kind: 'gate', recipe: 'none', ...once };
  const grade = (...nodes: GraphNodeSpec[]) => gradeReachable(policy, 'ask', [ask, ...nodes], [{ from: 'ask', to: 'step' }], undefined,
    node => node.kind === 'hitl' ? { approval: { approval: 'Go on?' } } : {})?.kind;
  expect(grade(step)).toBeUndefined();
  expect(grade({ ...step, input: { action: 'pay' } })).toBe('payment');
  expect(grade({ ...step, secrets: { KEY: 'name' } })).toBe('secrets');
  expect(grade({ ...step, emits: ['ready'] }, { ...step, nodeId: 'purge', subscribes: [{} as never] })).toBe('deletion');
});

test('a step that runs something is unknown work, however harmless it looks', () => {
  const ask: GraphNodeSpec = { nodeId: 'ask', kind: 'hitl', recipe: 'approval:ask', ...once };
  const kind = (step: Partial<GraphNodeSpec>, recipe: object) => gradeReachable(policy, 'ask', [ask, { nodeId: 'step', kind: 'agent', recipe: 'cmd:step', ...once, ...step }],
    [{ from: 'ask', to: 'step' }], 'graphs/other.yaml', node => node.nodeId === 'ask' ? { approval: { approval: 'Go on?' } } : recipe)?.kind;
  expect(kind({}, { command: { command: 'node run.ts' } })).toBe('unknown-step');
  expect(kind({ recipe: 'prompt:step' }, { prompt: { prompt: 'Tidy the table' } })).toBe('unknown-step');
  expect(kind({ recipe: 'handler:step' }, {})).toBe('unknown-step');
  expect(kind({ recipe: 'none', requires: 'computer-use.run@1' }, {})).toBe('unknown-step');
  expect(kind({ recipe: 'none' }, {})).toBe('unknown-step');
  expect(kind({ kind: 'gate', recipe: 'none' }, {})).toBeUndefined();
});

test('missing reachable node fails closed; next approval ends the search', () => {
  const nodes: GraphNodeSpec[] = [
    { nodeId: 'ask', kind: 'hitl', recipe: 'approval:ask', ...once },
    { nodeId: 'next', kind: 'hitl', recipe: 'approval:next', ...once },
    { nodeId: 'delete', kind: 'agent', recipe: 'none', ...once },
  ];
  const resolve = (node: GraphNodeSpec) => node.kind === 'hitl' ? { approval: {} } : {};
  expect(gradeReachable(policy, 'ask', nodes, [{ from: 'ask', to: 'missing' }], undefined, resolve)?.kind).toBe('unresolved');
  expect(gradeReachable(policy, 'ask', nodes, [{ from: 'ask', to: 'next' }, { from: 'next', to: 'delete' }], undefined, resolve)).toBeUndefined();
});

test('lecture approval remains reversible in old form and Weave', () => {
  const graphPath = fileURLToPath(new URL('../../graphs/lecture/lecture-note.yaml', import.meta.url));
  const old = oldFormText(readFileSync(graphPath, 'utf8'), graphPath);
  const converted = weaveFromOldForm(old, { trusted: true });
  expect(converted.notCarried).toEqual([]);
  const recipes = recipesFor(graphPath, readFileSync(new URL('../../graphs/lecture/recipes.yaml', import.meta.url), 'utf8'));
  for (const result of [parseGraphTemplateYaml(old, graphPath), lowerGraphV2(converted.text, { trustedRecipes: true })]) {
    expect(result.errors).toEqual([]);
    const graph = result.template!;
    const resolve = (node: GraphNodeSpec) => resolveNodeRecipe(node, recipes, new Set());
    expect(graph.graphId).toBe('lecture-note');
    expect(resolve(graph.nodes.find(node => node.nodeId === 'confirm')!).approval?.irreversible).toBe(false);
    expect(gradeReachable(policy, 'confirm', graph.nodes, graph.edges, 'graphs/lecture/lecture-note.yaml', resolve)).toBeUndefined();
    expect(gradeReachable(policy, 'confirm', graph.nodes, graph.edges, 'graphs/lecture/lecture-note.yaml', resolve, node => node.nodeId !== 'pdf')?.nodeId).toBe('pdf');
    expect(gradeReachable(policy, 'confirm', graph.nodes, graph.edges, undefined, resolve)).toEqual({ nodeId: 'render', kind: 'unknown-step' });
  }
});

test('real lecture confirm remains reversible', () => {
  const graphPath = new URL('../../graphs/lecture/lecture-note.yaml', import.meta.url);
  const parsed = parseGraphTemplateYaml(oldFormText(readFileSync(graphPath, 'utf8'), fileURLToPath(graphPath)), fileURLToPath(graphPath));
  expect(parsed.errors).toEqual([]);
  const graph = parsed.template!;
  const recipes = recipesFor(graphPath.pathname, readFileSync(new URL('../../graphs/lecture/recipes.yaml', import.meta.url), 'utf8'));
  expect(resolveNodeRecipe(graph.nodes.find(node => node.nodeId === 'confirm')!, recipes, new Set()).approval?.irreversible).toBe(false);
  expect(gradeReachable(policy, 'confirm', graph.nodes, graph.edges, repositoryGraphFile(graphPath.pathname), node => resolveNodeRecipe(node, recipes, new Set()))).toBeUndefined();
  // The same graph with a step changed while running, or anywhere else, is unknown work.
  expect(gradeReachable(policy, 'confirm', graph.nodes, graph.edges, repositoryGraphFile(graphPath.pathname), node => resolveNodeRecipe(node, recipes, new Set()), node => node.nodeId !== 'pdf')?.nodeId).toBe('pdf');
  expect(gradeReachable(policy, 'confirm', graph.nodes, graph.edges, repositoryGraphFile('/tmp'), node => resolveNodeRecipe(node, recipes, new Set()))?.kind).toBe('unknown-step');
});
