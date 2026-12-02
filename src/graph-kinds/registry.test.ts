import { expect, test } from 'bun:test';
import { HARNESS_CORE_KINDS, WORKFLOW_CORE_KINDS, hasNodeKind, listNodeKinds, registerCoreKinds, registerNodeKind } from './registry.js';
import { NODE_CATALOG, getNodeSpec, renderCatalogList, searchNodes } from '../workflow-runtime/node-catalog.js';
import { WORKFLOW_NODE_VARIANT_KEYS } from '../workflow-runtime/schema.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';

const plugin = { graph: 'harness' as const, kind: 'job-coach:ncs-lookup', plugin: 'job-coach', description: 'Look up an NCS job', core: false };
const yaml = (kind: string) => `graph_id: t\nversion: 1\nentry_node: a\nterminal_nodes: [a]\nnodes: [{ node_id: a, kind: ${kind}, recipe: r, max_visits: 1 }]\nedges: []`;

test('core catalog shares the parser vocabulary, is idempotent and graph-scoped', () => {
  registerCoreKinds();
  registerCoreKinds();
  expect(listNodeKinds('harness').filter((kind) => kind.core).map((kind) => kind.kind)).toEqual([...HARNESS_CORE_KINDS]);
  expect(listNodeKinds('workflow').filter((kind) => kind.core).map((kind) => kind.kind)).toEqual([...WORKFLOW_NODE_VARIANT_KEYS]);
  expect(WORKFLOW_CORE_KINDS).toHaveLength(24);
  expect(WORKFLOW_CORE_KINDS).toContain('knowledge');
  expect(WORKFLOW_CORE_KINDS).toContain('subworkflow');
  // 출처: GRAPH-DECISION-NODE (decision 코어 종류 추가) 기준 HARNESS_CORE_KINDS 12종.
  expect(HARNESS_CORE_KINDS).toHaveLength(12);
  expect(hasNodeKind('harness', 'memory')).toBe(true);
  expect(hasNodeKind('harness', 'decision')).toBe(true);
  expect(hasNodeKind('harness', 'prompt')).toBe(true);
  expect(hasNodeKind('harness', 'classify')).toBe(true);
  expect(hasNodeKind('harness', 'capability')).toBe(true);
  expect(hasNodeKind('workflow', 'classify')).toBe(true);
  expect(parseGraphTemplateYaml(yaml('classify')).template?.nodes[0]?.kind).toBe('classify');
  expect(parseGraphTemplateYaml(yaml('prompt')).template?.nodes[0]?.kind).toBe('prompt');
  expect(listNodeKinds('workflow').filter((entry) => entry.core).every((entry) => entry.description.length > 0)).toBe(true);
  expect(hasNodeKind('workflow', 'hitl')).toBe(false);
  expect(hasNodeKind('harness', 'approval')).toBe(false);
});

test('registered plugin kind parses only after registration; collisions and invalid names are rejected', () => {
  expect(parseGraphTemplateYaml(yaml(plugin.kind)).errors.some((issue) => issue.path.endsWith('/kind'))).toBe(true);
  expect(registerNodeKind(plugin)).toEqual({ ok: true });
  expect(parseGraphTemplateYaml(yaml(plugin.kind)).template?.nodes[0]?.kind).toBe(plugin.kind);
  expect(registerNodeKind(plugin)).toEqual({ ok: false, reason: 'duplicate' });
  expect(registerNodeKind({ ...plugin, kind: 'agent' })).toEqual({ ok: false, reason: 'core-kind' });
  expect(registerNodeKind({ ...plugin, kind: 'other:x' })).toEqual({ ok: false, reason: 'bad-name' });
  expect(registerNodeKind({ ...plugin, kind: 'job-coach:x:y' })).toEqual({ ok: false, reason: 'bad-name' });
  expect(listNodeKinds('harness').filter((kind) => kind.kind === plugin.kind)).toHaveLength(1);
});

test('workflow core prompt remains registered while unsupported plugin prompt specs are rejected', () => {
  const entry = (kind: string, run: unknown) => ({
    graph: 'workflow' as const, kind: `demo:${kind}`, plugin: 'demo', description: 'prompt', core: false,
    run: run as { bash: string },
  });
  expect(hasNodeKind('workflow', 'prompt')).toBe(true);
  for (const [kind, run] of [
    ['prompt-valid', { prompt: 'Summarize $ARGUMENTS' }],
    ['prompt-empty', { prompt: '  ' }],
    ['prompt-number', { prompt: 42 }],
    ['prompt-mixed', { prompt: 'Hi', bash: 'echo hi' }],
  ] as const) expect(registerNodeKind(entry(kind, run))).toEqual({ ok: false, reason: 'bad-name' });
  expect(hasNodeKind('workflow', 'demo:prompt-valid')).toBe(false);
});

test('MCP run accepts gateway names and rejects empty, invalid, or mixed executor specs', () => {
  const entry = (kind: string, run: unknown) => ({
    graph: 'workflow' as const, kind: `demo:${kind}`, plugin: 'demo', description: 'mcp', core: false,
    run: run as { mcp: { server: string; tool: string; args?: Record<string, unknown> } },
  });
  const valid = { mcp: { server: 'ncs_1', tool: 'search-units', args: { limit: '{{inputs.limit}}' } } };
  expect(registerNodeKind(entry('mcp-valid', valid))).toEqual({ ok: true });
  expect(listNodeKinds('workflow').find((kind) => kind.kind === 'demo:mcp-valid')?.run).toEqual(valid);
  for (const [kind, spec] of [
    ['empty-server', { server: '', tool: 'search' }],
    ['empty-tool', { server: 'ncs', tool: '' }],
    ['bad-server', { server: 'NCS', tool: 'search' }],
    ['bad-tool', { server: 'ncs', tool: 'search.units' }],
    ['bad-args', { server: 'ncs', tool: 'search', args: [] }],
    ['numeric-server', { server: 123, tool: 'search' }],
    ['numeric-tool', { server: 'ncs', tool: 456 }],
    ['object-server', { server: { toString: () => 'ncs' }, tool: 'search' }],
    ['object-tool', { server: 'ncs', tool: { toString: () => 'search' } }],
  ] as const) {
    expect(registerNodeKind(entry(kind, { mcp: spec }))).toEqual({ ok: false, reason: 'bad-name' });
  }
  expect(registerNodeKind(entry('mixed', { ...valid, bash: 'echo x' }))).toEqual({ ok: false, reason: 'bad-name' });
});

test('GRAPH-UNIFY-KINDS: node catalog is a view over the registry 24-kind vocabulary (showroom · subworkflow)', () => {
  expect(NODE_CATALOG).toHaveLength(24);
  expect([...new Set(NODE_CATALOG.map((spec) => spec.kind))].sort()).toEqual([...WORKFLOW_CORE_KINDS].sort());
  expect(new Set(NODE_CATALOG.map((spec) => spec.kind)).size).toBe(24);
  expect(getNodeSpec('showroom')).toBeDefined();
  expect(getNodeSpec('subworkflow')).toBeDefined();
  expect(searchNodes('showroom')[0]?.spec.kind).toBe('showroom');
  expect(renderCatalogList()).toContain('showroom');
  expect(renderCatalogList()).toContain('subworkflow');
  for (const spec of NODE_CATALOG) {
    expect(spec.category).toBeDefined();
    expect(spec.summary.length).toBeGreaterThan(0);
    expect(spec.yamlKey.length).toBeGreaterThan(0);
  }
});

test('workflow and harness plugin kinds keep declarative run/egress/secrets; core kinds cannot carry run', () => {
  const bashRun = { bash: 'printf %s {{inputs.msg}}' };
  const cftRun = { cft: { method: 'rca', config: { topic: '{{inputs.topic}}' } } };
  expect(registerNodeKind({ graph: 'workflow', kind: 'demo:keeps-run', plugin: 'demo', description: 'echo', core: false, run: bashRun })).toEqual({ ok: true });
  expect(listNodeKinds('workflow').find((kind) => kind.kind === 'demo:keeps-run')?.run).toEqual(bashRun);
  expect(registerNodeKind({
    ...plugin,
    kind: 'job-coach:with-run',
    run: bashRun,
    egress: { hosts: ['api.example.test'] },
    secrets: ['API_TOKEN'],
  })).toEqual({ ok: true });
  expect(listNodeKinds('harness').find((kind) => kind.kind === 'job-coach:with-run')).toMatchObject({
    run: bashRun,
    egress: { hosts: ['api.example.test'] },
    secrets: ['API_TOKEN'],
  });
  expect(registerNodeKind({ ...plugin, kind: 'job-coach:with-cft', run: cftRun })).toEqual({ ok: true });
  expect(registerNodeKind({ ...plugin, kind: 'job-coach:bad-cft', run: { cft: { method: 'BAD METHOD' } } })).toEqual({ ok: false, reason: 'bad-name' });
  expect(registerNodeKind({ ...plugin, kind: 'job-coach:bad-egress', run: bashRun, egress: { hosts: ['*'] } })).toEqual({ ok: false, reason: 'bad-name' });
  expect(registerNodeKind({ graph: 'workflow', kind: 'bash', description: 'x', core: true, run: bashRun })).toEqual({ ok: false, reason: 'core-kind' });
});
