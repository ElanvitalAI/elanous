import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { debug } from '../debug/log.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { getUserConfig } from '../user-config.js';
import { runWorkflowViaGraphToCompletion as runWorkflowToCompletion } from './wf-graph-native.js';
import { setWorkflowPin } from '../workflow-runtime/pin-data.js';
import { join } from 'node:path';
import { parseWorkflowYaml } from '../workflow-runtime/parser.js';
import { validateWorkflow } from '../workflow-runtime/schema.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-65780-PROOF.js';
import { workflowToGraph, walkWorkflowGraph } from './wf-to-graph.js';
import type { WorkflowDefinition, WorkflowDeps } from '../workflow-runtime/types.js';

const workflow = (nodes: WorkflowDefinition['nodes']): WorkflowDefinition => ({ name: 'branch', description: 'branch', nodes });

test('repair proof scene runs workflow validation and projection', async () => {
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
  expect(result).toEqual({ ok: true });
  expect(events).toEqual([{ name: 'workflow-variants', data: { call: 'subgraph', nested: 'subworkflow', invalidRejected: true } }]);
});

test('validation keeps graph calls and subworkflows distinct after integration', () => {
  const nodes = [
    { id: 'call', call: 'unit@1', arguments: 'hello' },
    { id: 'nested', kind: 'subworkflow', workflow: 'child-flow', inputs: { value: 'hello' } },
  ];
  const valid = validateWorkflow({ name: 'branch', description: 'branch', nodes });
  expect(valid.ok).toBe(true);
  expect(valid.workflow?.nodes).toEqual(nodes);
  const projected = valid.workflow && workflowToGraph(valid.workflow);
  expect(projected?.ok).toBe(true);
  if (projected?.ok) expect(projected.graph.template.nodes.map(node => node.kind)).toEqual(['subgraph', 'subworkflow']);
  for (const call of ['', '  ', 0, null]) {
    const invalid = validateWorkflow({ name: 'branch', description: 'branch', nodes: [{ id: 'call', call }] });
    expect(invalid.ok).toBe(false);
    expect(invalid.issues).toContainEqual({ path: 'nodes[0].call', message: "'call' must be a non-empty string" });
  }
  const mixed = validateWorkflow({ name: 'branch', description: 'branch', nodes: [{ ...nodes[1], call: 'unit@1' }] });
  expect(mixed.ok).toBe(false);
  expect(mixed.issues).toContainEqual({ path: 'nodes[0]', message: "'call' cannot be combined with another node variant" });
});

test('projection orders join dependencies without dropping the original recipes or mutating YAML', () => {
  const input = workflow([
    { id: 'first', bash: 'echo first' },
    { id: 'second', bash: '$first.output', depends_on: ['first'] },
    { id: 'third', bash: '$first.output', depends_on: ['first'] },
    { id: 'join', bash: '$second.output $third.output', depends_on: ['second', 'third'] },
  ]);
  const before = JSON.stringify(input);
  const result = workflowToGraph(input);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(walkWorkflowGraph(result.graph)).toEqual(['first', 'second', 'third', 'join']);
  expect(result.graph.template.edges).toEqual([
    { from: 'first', to: 'second' }, { from: 'second', to: 'third' }, { from: 'third', to: 'join' },
  ]);
  expect(result.graph.recipes.join).toBe(input.nodes[3]);
  expect(JSON.stringify(input)).toBe(before);
});

test('workflow conditional, approval and trigger stay distinct from graph hitl and cursor outcomes', () => {
  const input = workflow([
    { id: 'start', manualTrigger: {} },
    { id: 'approve', approval: { message: 'go?', delivery: 'telegram' }, depends_on: ['start'] },
    { id: 'branch', bash: 'echo ok', depends_on: ['approve'], when: "$approve.output == 'go'" },
  ]);
  const result = workflowToGraph(input);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.graph.template.nodes.map(node => node.kind)).toEqual(['manualTrigger', 'approval', 'bash']);
  expect(result.graph.recipes.approve).toEqual(input.nodes[1]);
  expect(result.graph.recipes.branch).toEqual(input.nodes[2]);
});

test('trigger scheduling remains with workflow runtime; graph projection does not advertise an unregistered cron', () => {
  const definition = workflow([
    { id: 'trigger', scheduleTrigger: { type: 'cron', cron: '0 8 * * *' } },
    { id: 'work', bash: 'echo work', depends_on: ['trigger'] },
  ]);
  const converted = workflowToGraph(definition);
  expect(converted.ok).toBe(true);
  if (!converted.ok) return;
  expect(converted.graph.template.loop?.trigger).toBeUndefined();
  expect(converted.graph.recipes.trigger).toBe(definition.nodes[0]);
  expect(walkWorkflowGraph(converted.graph)).toEqual(['trigger', 'work']);
});

test('graph metadata guards recipe dispatch and rejects a changed visit budget or kind', () => {
  const result = workflowToGraph(workflow([{ id: 'first', bash: 'one' }]));
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const spec = result.graph.template.nodes[0]!;
  for (const changed of [
    { ...spec, kind: 'prompt' },
    { ...spec, recipe: 'cmd:other' },
    { ...spec, maxVisits: 2 },
  ]) {
    const graph = { ...result.graph, template: { ...result.graph.template, nodes: [changed] } };
    expect(() => walkWorkflowGraph(graph)).toThrow();
  }
  expect(walkWorkflowGraph(result.graph)).toEqual(['first']);
});

test('iteration stays a workflow recipe, not a graph visit budget or unconsumed fanOut', async () => {
  const definition = workflow([{ id: 'each', iteration: { items: '["a","b"]', body: 'echo $item' } }]);
  const converted = workflowToGraph(definition);
  expect(converted.ok).toBe(true);
  if (!converted.ok) return;
  expect(converted.graph.template.nodes[0]).toEqual({ nodeId: 'each', kind: 'iteration', recipe: 'workflow:each', maxVisits: 1 });
  const calls: string[] = [];
  const deps: WorkflowDeps = { callLLM: async () => '', runBash: async body => {
    calls.push(body);
    return { stdout: body, stderr: '', exitCode: 0 };
  } };
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-iteration-'));
  try {
    setElanousConfigDir(join(dir, 'config'));
    const opts = { workflow: definition, arguments: '', artifactsDir: dir };
    const graph = await runWorkflowToCompletion(opts, deps);
    expect(graph.outputs.each?.output).toEqual(['echo a', 'echo b']);
    expect(calls).toEqual(['echo a', 'echo b']);
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('changing the workflow recipe body changes the compatibility executor result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-recipe-'));
  const configDir = join(dir, 'config');
  const deps: WorkflowDeps = { callLLM: async () => '', runBash: async body =>
    ({ stdout: body, stderr: '', exitCode: 0 }) };
  try {
    setElanousConfigDir(configDir);
    const run = (body: string) => runWorkflowToCompletion({
      workflow: workflow([{ id: 'step', bash: body }]), arguments: '', artifactsDir: dir,
    }, deps);
    const first = await run('alpha');
    const changed = await run('beta');
    expect(first.outputs.step?.output).toBe('alpha');
    expect(changed.outputs.step?.output).toBe('beta');
    expect(first.events.map(event => event.type)).toEqual(changed.events.map(event => event.type));
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('workflow condition remains executable through the graph recipe adapter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-when-'));
  const configDir = join(dir, 'config');
  const calls: string[] = [];
  const deps: WorkflowDeps = { callLLM: async () => '', runBash: async body => {
    calls.push(body);
    return { stdout: body, stderr: '', exitCode: 0 };
  } };
  try {
    setElanousConfigDir(configDir);
    const run = (condition: string) => runWorkflowToCompletion({ workflow: workflow([
      { id: 'first', bash: 'one' },
      { id: 'conditional', bash: 'two', depends_on: ['first'], when: condition },
    ]), arguments: '', artifactsDir: dir }, deps);
    const skipped = await run("$first.output == 'other'");
    expect(skipped.events.some(event => event.type === 'node_skipped' && event.nodeId === 'conditional')).toBe(true);
    const executed = await run("$first.output == 'one'");
    expect(executed.outputs.conditional?.output).toBe('two');
    expect(calls).toEqual(['one', 'one', 'two']);
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('graph compatibility preserves fromNode and onlyNode selection and upstream output substitution', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-selection-'));
  const configDir = join(dir, 'config');
  const calls: string[] = [];
  const deps: WorkflowDeps = { callLLM: async () => '', runBash: async body => {
    calls.push(body);
    return { stdout: body, stderr: '', exitCode: 0 };
  } };
  const definition = workflow([
    { id: 'first', bash: 'one' },
    { id: 'last', bash: '$first.output', depends_on: ['first'] },
  ]);
  try {
    setElanousConfigDir(configDir);
    const upstream = { first: { ok: true, output: 'saved', durationMs: 0 } };
    const from = await runWorkflowToCompletion({ workflow: definition, arguments: '', artifactsDir: dir,
      fromNode: 'last', previousOutputs: upstream }, deps);
    expect(from.outputs.last?.output).toBe('saved');
    const only = await runWorkflowToCompletion({ workflow: definition, arguments: '', artifactsDir: dir,
      onlyNode: 'last' }, deps);
    expect(only.events.filter(event => event.type === 'node_start').map(event => event.nodeId)).toEqual(['last']);
    expect(calls).toEqual(['saved', '']);
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('parallelism and error routes are retained as workflow recipes', () => {
  // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 · 2 는 «>1» 최소값.
  const parallel = workflowToGraph({ ...workflow([{ id: 'a', bash: 'a' }]), concurrency: 2 });
  expect(parallel.ok).toBe(true);
  // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — projection keeps the workflow concurrency it was given.
  if (parallel.ok) expect(parallel.graph.concurrency).toBe(2);
  const routed = workflowToGraph(workflow([{ id: 'a', bash: 'a', on_error: 'b' }, { id: 'b', bash: 'b' }]));
  expect(routed.ok).toBe(true);
  if (routed.ok) expect(routed.graph.recipes.a?.on_error).toBe('b');
});

test('concurrent workflows use the graph cursor and preserve overlapping execution', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-concurrency-'));
  const configDir = join(dir, 'config');
  let active = 0;
  let peak = 0;
  const deps: WorkflowDeps = { callLLM: async () => '', runBash: async body => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return { stdout: body, stderr: '', exitCode: 0 };
  } };
  // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 · 2 는 «>1» 최소값.
  const definition = { ...workflow([{ id: 'a', bash: 'a' }, { id: 'b', bash: 'b' }]), concurrency: 2 };
  try {
    setElanousConfigDir(configDir);
    const before = debug.events(100).filter(event => event.category === 'graph.unify' && event.event === 'wf-fallback').length;
    const result = await runWorkflowToCompletion({ workflow: definition, arguments: '', artifactsDir: dir }, deps);
    expect(result.ok).toBe(true);
    expect(Object.keys(result.outputs)).toEqual(['a', 'b']);
    expect(peak).toBe(2);
    const logs = debug.events(100).filter(event => event.category === 'graph.unify' && event.event === 'wf-fallback');
    expect(logs).toHaveLength(before);
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('parallel and error-route executions retain workflow event/output shape without fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-'));
  const configDir = join(dir, 'config');
  const calls: string[] = [];
  const deps: WorkflowDeps = { callLLM: async () => '', runBash: async body => {
    calls.push(body);
    return { stdout: body, stderr: '', exitCode: 0 };
  } };
  const supported = workflow([{ id: 'first', bash: 'one' }, { id: 'last', bash: '$first.output', depends_on: ['first'] }]);
  // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 · 2 는 «>1» 최소값.
  const unsupported = { ...supported, concurrency: 2 };
  try {
    setElanousConfigDir(configDir);
    const run = (definition: WorkflowDefinition) => runWorkflowToCompletion({ workflow: definition, arguments: '', artifactsDir: dir }, deps);
    const graph = await run(supported);
    expect(graph.ok).toBe(true);
    expect(graph.outputs.last?.output).toBe('one');
    expect(graph.events.filter(event => event.type === 'node_start').map(event => event.nodeId)).toEqual(['first', 'last']);
    const before = debug.events(100).filter(event => event.category === 'graph.unify' && event.event === 'wf-fallback').length;
    const fallback = await run(unsupported);
    expect(fallback.ok).toBe(true);
    expect(fallback.events.map(event => event.type)).toEqual(graph.events.map(event => event.type));
    // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — wf-fallback 로그 창(최근 100건) · concurrency>1 은 이제 변환 대상.
    expect(debug.events(100).filter(event => event.category === 'graph.unify' && event.event === 'wf-fallback').length).toBe(before);
    const onError = workflow([{ id: 'failed', bash: 'broken', on_error: 'recover' }, { id: 'recover', bash: 'recovered' }]);
    const failureDeps: WorkflowDeps = { ...deps, runBash: async body => ({ stdout: body, stderr: '', exitCode: body === 'broken' ? 1 : 0 }) };
    const recover = () => runWorkflowToCompletion({ workflow: onError, arguments: '', artifactsDir: dir }, failureDeps);
    const recovered = await recover();
    expect(recovered.outputs.recover?.output).toBe('recovered');
    // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — wf-fallback 로그 창(최근 100건) · concurrency>1 은 이제 변환 대상.
    expect(debug.events(100).filter(event => event.category === 'graph.unify' && event.event === 'wf-fallback').length).toBe(before);
    expect(calls).toEqual(Array(4).fill('one'));
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

for (const [file, call] of [
  ['find-the-cause-together.yaml', 'union:group-chat@^1'],
  ['pile-into-one-table.yaml', 'union:map-reduce@^1'],
] as const) {
  test(`${file} preserves its Union call in graph projection`, () => {
    const path = join(import.meta.dir, '../../samples/workflows/templates', file);
    const parsed = parseWorkflowYaml(readFileSync(path, 'utf8'));
    expect(parsed.ok, JSON.stringify(parsed.issues)).toBe(true);
    if (!parsed.workflow) throw new Error(`Could not parse ${file}`);
    const projected = workflowToGraph(parsed.workflow);
    expect(projected.ok).toBe(true);
    if (!projected.ok) throw new Error(projected.reason);
    const node = parsed.workflow.nodes.find(candidate => 'call' in candidate);
    expect(node).toMatchObject({ call });
    if (!node) throw new Error(`Missing Union call in ${file}`);
    expect(projected.graph.recipes[node.id]).toEqual(node);
    expect(walkWorkflowGraph(projected.graph)).toContain(node.id);
  });
}

test('graph calls reject invalid or conflicting declarations and fail closed on execution', async () => {
  for (const body of ['call: ""', 'call: unit@1\n    bash: echo', 'call: unit@1\n    arguments: 7', 'call: unit@1\n    kind: subworkflow']) {
    const result = parseWorkflowYaml(`name: call-test\ndescription: test\nnodes:\n  - id: work\n    ${body}\n`);
    expect(result.ok, body).toBe(false);
  }
  const parsed = parseWorkflowYaml('name: call-test\ndescription: test\nnodes:\n  - id: work\n    call: unit@1\n');
  expect(parsed.ok).toBe(true);
  if (!parsed.workflow) throw new Error('workflow missing');
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-call-'));
  try {
    setElanousConfigDir(join(dir, 'config'));
    const result = await runWorkflowToCompletion({ workflow: parsed.workflow, arguments: '', artifactsDir: dir },
      { callLLM: async () => '', runBash: async () => ({ stdout: '', stderr: '', exitCode: 0 }) });
    expect(result.ok).toBe(false);
    expect(result.outputs.work?.error).toContain('graph unit calls cannot be executed by the workflow runtime');
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('all 21 repository workflow YAML files have a measured conversion rate', () => {
  const root = join(import.meta.dir, '../../samples/workflows');
  const paths = [root, join(root, 'templates')].flatMap(dir => readdirSync(dir).filter(name => name.endsWith('.yaml')).map(name => join(dir, name)));
  // source: samples/workflows/ and samples/workflows/templates/ at this revision.
  expect(paths).toHaveLength(26);
  const results = paths.map(file => {
    const parsed = parseWorkflowYaml(readFileSync(file, 'utf8'));
    expect(parsed.workflow, `${file}: ${JSON.stringify(parsed.issues)}`).toBeDefined();
    return { file, converted: parsed.workflow ? workflowToGraph(parsed.workflow) : null };
  });
  const converted = results.filter(result => result.converted?.ok).length;
  // source: samples/workflows/ and samples/workflows/templates/ at this revision.
  expect(converted).toBe(26);
  expect(results.filter(result => !result.converted?.ok).map(result => result.file)).toEqual([]);
  for (const result of results) {
    if (!result.converted?.ok) continue;
    expect(walkWorkflowGraph(result.converted.graph)).toHaveLength(result.converted.graph.template.nodes.length);
  }
});


test('six trigger recipes execute through projection with their workflow output intact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-triggers-'));
  try {
    setElanousConfigDir(join(dir, 'config'));
    const nodes = [
      { id: 'schedule', scheduleTrigger: { type: 'cron', cron: '0 8 * * *' } },
      { id: 'webhook', webhookTrigger: { method: 'POST', path: '/hook' } },
      { id: 'discord', discordTrigger: { kind: 'message' } },
      { id: 'telegram', telegramTrigger: { kind: 'message' } },
      { id: 'manual', manualTrigger: {} },
      { id: 'chat', chatTrigger: { path: '/chat' } },
    ] as WorkflowDefinition['nodes'];
    // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 · 2 는 «>1» 최소값.
    const definition = { ...workflow(nodes), concurrency: 2 };
    const projection = workflowToGraph(definition);
    expect(projection.ok).toBe(true);
    const result = await runWorkflowToCompletion({ workflow: definition, arguments: '{"value":1}', artifactsDir: dir },
      { callLLM: async () => '', runBash: async () => ({ stdout: '', stderr: '', exitCode: 0 }) });
    expect(result.ok).toBe(true);
    for (const id of ['schedule', 'webhook', 'discord', 'telegram', 'manual', 'chat']) {
      expect(result.outputs[id]?.output).toMatchObject({ kind: id });
    }
    expect(result.outputs.webhook?.output).toMatchObject({ body: { value: 1 } });
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('pins bypass execution in projected concurrent workflows and flow downstream', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-pin-'));
  try {
    setElanousConfigDir(join(dir, 'config'));
    // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 · 2 는 «>1» 최소값.
    const definition = { ...workflow([{ id: 'a', bash: 'do-not-run' }, { id: 'b', bash: '$a.output', depends_on: ['a'] }]), concurrency: 2 };
    expect(setWorkflowPin(definition.name, 'a', 'pinned').ok).toBe(true);
    const calls: string[] = [];
    const result = await runWorkflowToCompletion({ workflow: definition, arguments: '', artifactsDir: dir },
      { callLLM: async () => '', runBash: async body => { calls.push(body); return { stdout: body, stderr: '', exitCode: 0 }; } });
    expect(result.ok).toBe(true);
    expect(result.outputs.b?.output).toBe('pinned');
    expect(calls).toEqual(['pinned']);
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('projected error handler runs only after failure, and is skipped after success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf2g-error-'));
  try {
    setElanousConfigDir(join(dir, 'config'));
    // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 · 2 는 «>1» 최소값.
    const definition = { ...workflow([{ id: 'source', bash: 'source', on_error: 'handler' }, { id: 'handler', bash: 'handler' }]), concurrency: 2 };
    for (const fails of [true, false]) {
      const calls: string[] = [];
      const result = await runWorkflowToCompletion({ workflow: definition, arguments: '', artifactsDir: dir }, {
        callLLM: async () => '', runBash: async body => {
          calls.push(body);
          return { stdout: body, stderr: '', exitCode: body === 'source' && fails ? 1 : 0 };
        },
      });
      expect(result.ok).toBe(true);
      expect(calls).toEqual(fails ? ['source', 'handler'] : ['source']);
      if (!fails) expect(result.events.some(e => e.type === 'node_skipped' && e.nodeId === 'handler')).toBe(true);
    }
  } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});
