import { expect, test } from 'bun:test';
import { simWorldScenarios } from './canvas-scope-regen.js';

test('scope scene invokes the v2 chip and lowering guard', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_name: string, value: unknown) => events.push(value) } };
  expect(await simWorldScenarios[0]!.run(ctx as never)).toEqual({ ok: true });
  expect(events).toHaveLength(2);
});

const chatModule = '../../../../apps/pwa/src/components/editor/GraphWizardChat.tsx';
const { canvasScopeChip, canvasScopeOutsideCount, GraphWizardChat } = await import(chatModule);

const canvasYaml = `graph_id: scope-test
entry_node: a
terminal_nodes: [done]
policy: { allow: read }
nodes:
  - { node_id: a, kind: agent, recipe: 'cmd:a' }
  - { node_id: b, kind: agent, recipe: 'cmd:b' }
edges:
  - { from: a, on: outcome, map: { approved: b, rejected: done } }
  - { from: b, to: done }
`;

test('canvas chip retains node IDs, YAML and named boundary exits', () => {
  const chip = canvasScopeChip(canvasYaml, ['a']);
  expect(chip.nodeIds).toEqual(['a']);
  expect(chip.yaml).toContain('node_id: a');
  expect(chip.yaml).toContain('approved: b');
  expect(chip.boundaryEdges).toEqual([{ from: 'a', on: 'outcome', map: { approved: 'b', rejected: 'done' } }]);
});

test('canvas guard allows internal edits and counts outside node, edge and policy edits', () => {
  const scope = ['a'];
  expect(canvasScopeOutsideCount(canvasYaml, canvasYaml.replace('cmd:a', 'cmd:new'), scope)).toBe(0);
  expect(canvasScopeOutsideCount(canvasYaml, canvasYaml.replace('approved: b', 'approved: a'), ['a', 'b'])).toBe(0);
  expect(canvasScopeOutsideCount(canvasYaml, canvasYaml.replace('rejected: done', 'rejected: b'), ['a', 'b'])).toBe(1);
  expect(canvasScopeOutsideCount(canvasYaml, canvasYaml.replace('cmd:b', 'cmd:new'), scope)).toBe(1);
  expect(canvasScopeOutsideCount(canvasYaml, canvasYaml.replace('policy: { allow: read }', 'policy: { allow: write }'), scope)).toBe(1);
  expect(canvasScopeOutsideCount(canvasYaml, canvasYaml.replace('from: b, to: done', 'from: b, to: a'), scope)).toBe(2);
  expect(canvasScopeOutsideCount(canvasYaml, canvasYaml.replace('approved: b', 'approved: done'), scope)).toBe(2);
  expect(() => canvasScopeOutsideCount(canvasYaml, canvasYaml.replace("node_id: b", "node_id: a"), scope)).toThrow('범위 검사 실패');
});

import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fromYaml, toYaml } from '../../../../apps/pwa/src/components/editor/graph-canvas-model';

const pwaRequire = createRequire(resolve(import.meta.dir, '../../../../apps/pwa/package.json'));
const React = pwaRequire('react') as { createElement: (...args: any[]) => any; Fragment: unknown };
const renderer = pwaRequire('react-test-renderer') as { create: (...args: any[]) => any; act: (fn: () => unknown) => Promise<void> };

test('real wizard chat sends the chip and refuses an outside change before onApply', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const graph = fromYaml(canvasYaml);
  const yaml = toYaml(graph);
  const candidate = toYaml({ ...graph, nodes: graph.nodes.map(node => node.id === 'b' ? { ...node, recipe: 'cmd:changed' } : node) });
  let applied = 0;
  let sent = '';
  let root!: ReturnType<typeof renderer.create>;
  await renderer.act(async () => {
    root = renderer.create(React.createElement(GraphWizardChat, {
      client: { graphWizard: async (body: { prompt: string }) => { sent = body.prompt; return { ok: true, yaml: candidate, issues: [] }; } },
      current: () => ({ graph, yaml, selectedNodeIds: ['a'] }),
      onApply: () => { applied++; }, onRestore: () => {},
    }));
  });
  await renderer.act(async () => { root.root.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: '수정' } }); });
  await renderer.act(async () => { root.root.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(10); });
  expect(sent).toContain('선택 범위 노드: a');
  expect(sent).toContain('approved');
  expect(root.root.findByProps({ 'data-testid': 'scope-chip' })).toBeDefined();
  expect(root.root.findAllByProps({ 'data-tone': 'error' }).length).toBe(1);
  expect(applied).toBe(0);
  await renderer.act(async () => root.unmount());
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

test('real wizard chat applies an internal change with unchanged boundary exits', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const graph = fromYaml(canvasYaml), yaml = toYaml(graph);
  // Model a wizard reply editing only the recipe. Re-serializing the whole model also changes terminal_nodes and defaults.
  const candidate = yaml.replace('cmd:a', 'cmd:changed');
  expect(candidate).not.toBe(yaml);
  expect(canvasScopeOutsideCount(yaml, candidate, ['a'])).toBe(0);
  let applied = 0;
  let root!: ReturnType<typeof renderer.create>;
  await renderer.act(async () => { root = renderer.create(React.createElement(GraphWizardChat, {
    client: { graphWizard: async () => ({ ok: true, yaml: candidate, issues: [] }) },
    current: () => ({ graph, yaml, selectedNodeIds: ['a'] }),
    onApply: () => { applied++; }, onRestore: () => {},
  })); });
  expect(root.root.findByProps({ 'data-testid': 'active-scope-chip' })).toBeDefined();
  await renderer.act(async () => { root.root.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: '수정' } }); });
  await renderer.act(async () => { root.root.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(10); });
  expect(applied).toBe(1);
  await renderer.act(async () => root.unmount());
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

import { scopeChip as createGraphScopeChip, outsideScopeCount } from '../../../graph-v2/author/scope-lock.js';
import { generateSchemaSampleGraphYaml } from '../../../graph-v2/schema.js';

test('shared scope guard counts an outside graph modification', () => {
  const original = generateSchemaSampleGraphYaml({ id: 'scope-test', layer: 'flow', nodeType: 'gate', cap: 'L0' });
  const changed = original.replace('purpose: Generated parity check for gate', 'purpose: changed outside scope');
  expect(outsideScopeCount(original, changed, ['step_scope_test'])).toBe(1);
});

test('scope chip and scoped lowering preserve boundary exits and reject external edits', () => {
  const original = `apiVersion: elanous.dev/graph/v2
graph: { id: scope, version: 1.0.0, layer: flow, purpose: test }
entry: a
terminal: [done]
nodes:
  - { id: a, type: gate }
  - { id: b, type: gate }
edges:
  - { from: a, on: outcome, map: { approved: b, rejected: done } }
  - { from: b, to: done }
`;
  const chip = createGraphScopeChip(original, ['a']);
  expect(chip.nodeIds).toEqual(['a']);
  expect(chip.yaml).toContain('approved: b');
  expect(chip.yaml).toContain('rejected: done');
  expect(chip.boundaryEdges).toEqual([{ from: 'a', on: 'outcome', map: { approved: 'b', rejected: 'done' } }]);
  const scope = { original, nodeIds: ['a'] };
  const external = original.replace('id: b, type: gate', 'id: b, type: prompt').replace('purpose: test', 'purpose: changed');
  expect(outsideScopeCount(scope.original, external, scope.nodeIds)).toBe(2);
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7c — 경계 출구를 바꾼 diff 는 범위 밖 변경이 하나 이상
  expect(outsideScopeCount(scope.original, original.replace('approved: b', 'approved: done'), scope.nodeIds)).toBeGreaterThan(0);
  expect(outsideScopeCount(scope.original, original, scope.nodeIds)).toBe(0);
});

test('real canvas selection reaches the real chat and blocks an outside edit', async () => {
  const g = globalThis as Record<string, unknown>;
  const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'ResizeObserver', 'requestAnimationFrame', 'SVGElement'] as const;
  const originals = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(g, key)]));
  const noop = () => {};
  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  g.SVGElement = class {};
  g.window = { setTimeout, clearTimeout, requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), cancelAnimationFrame: (id: number) => clearTimeout(id), addEventListener: noop, removeEventListener: noop, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) };
  let root: ReturnType<typeof renderer.create> | undefined;
  try {
    const canvasModule = '../../../../apps/pwa/src/components/editor/GraphCanvasEditor.tsx';
    const hookModule = '../../../../apps/pwa/src/components/editor/use-wizard-canvas.ts';
    const { GraphCanvasEditor } = await import(canvasModule);
    const { useWizardCanvas } = await import(hookModule);
    const graph = fromYaml(canvasYaml);
    const changed = toYaml({ ...graph, nodes: graph.nodes.map(node => node.id === 'b' ? { ...node, recipe: 'cmd:outside' } : node) });
    let prompt = '';
    function App() {
      const wizard = useWizardCanvas();
      return React.createElement(React.Fragment, null,
        React.createElement(GraphCanvasEditor, { palette: [], client: null, initialGraph: graph, replace: wizard.replace, onChange: wizard.onChange }),
        React.createElement(GraphWizardChat, { current: wizard.current, laid: wizard.laid, onApply: wizard.apply, onRestore: wizard.restore,
          client: { graphWizard: async (body: { prompt: string }) => { prompt = body.prompt; return { ok: true, yaml: changed, issues: [] }; } } }));
    }
    const createNodeMock = () => ({ closest: () => null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, getRootNode: () => null, focus: noop, blur: noop, scrollTo: noop, addEventListener: noop, removeEventListener: noop, setAttribute: noop, getBoundingClientRect: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }), clientWidth: 1000, clientHeight: 600, offsetWidth: 1000, offsetHeight: 600, style: {} });
    await renderer.act(async () => { root = renderer.create(React.createElement(App), { createNodeMock }); });
    await renderer.act(async () => { root!.root.findAll((node: { props: Record<string, unknown> }) => typeof node.props.onNodeClick === 'function' && Array.isArray(node.props.nodes))[0].props.onNodeClick({}, { id: 'a', type: 'canvas' }); });
    expect(root!.root.findByProps({ 'data-testid': 'active-scope-chip' })).toBeDefined();
    const canvas = () => root!.root.findAll((node: { props: Record<string, unknown> }) => typeof node.props.onNodeClick === 'function' && Array.isArray(node.props.nodes))[0];
    await renderer.act(async () => { canvas().props.onNodeClick({ shiftKey: true }, { id: 'b', type: 'canvas' }); });
    expect(root!.root.findByProps({ 'data-testid': 'active-scope-chip' }).findByType('summary').children.join('')).toContain('a, b');
    await renderer.act(async () => { canvas().props.onNodeClick({ shiftKey: true }, { id: 'b', type: 'canvas' }); });
    expect(root!.root.findByProps({ 'data-testid': 'active-scope-chip' }).findByType('summary').children.join('')).toContain('a');
    await renderer.act(async () => { root!.root.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: '수정' } }); });
    await renderer.act(async () => { root!.root.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(10); });
    expect(prompt).toContain('선택 범위 노드: a');
    expect(root!.root.findAllByProps({ 'data-tone': 'error' }).length).toBe(1);
  } finally {
    if (root) await renderer.act(async () => root!.unmount());
    await Bun.sleep(850);
    for (const key of keys) { const old = originals.get(key); if (old) Object.defineProperty(g, key, old); else delete g[key]; }
  }
});

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('tree CLI executes the real scope scene in an isolated test universe for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-scope-'));
  try {
    for (const seed of [1, 2, 3]) {
      const runId = `canvas-scope-${seed}`;
      const result = await simCli(['--config-dir', join(root, 'config'), 'sim', 'world', 'run', 'graph', '--only', 'CANVAS-SCOPE-REGEN', '--seed', String(seed), '--run-id', runId],
        { mode: 'spawn', stateRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 });
      expect(result.exitCode).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict])).toEqual([['CANVAS-SCOPE-REGEN', 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 300_000);

test('without a selection the ordinary wizard request and apply behavior are preserved', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const graph = fromYaml(canvasYaml), yaml = toYaml(graph);
  const candidate = toYaml({ ...graph, nodes: graph.nodes.map(node => node.id === 'b' ? { ...node, recipe: 'cmd:changed' } : node) });
  let applied = 0, sent = '';
  let root!: ReturnType<typeof renderer.create>;
  try {
    await renderer.act(async () => { root = renderer.create(React.createElement(GraphWizardChat, {
      client: { graphWizard: async (body: { prompt: string }) => { sent = body.prompt; return { ok: true, yaml: candidate, issues: [] }; } },
      current: () => ({ graph, yaml }), onApply: () => { applied++; }, onRestore: () => {},
    })); });
    await renderer.act(async () => { root.root.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: '수정' } }); });
    await renderer.act(async () => { root.root.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(10); });
    expect(sent).toBe('수정');
    expect(applied).toBe(1);
    expect(root.root.findAllByProps({ 'data-testid': 'scope-chip' })).toHaveLength(0);
  } finally {
    if (root) await renderer.act(async () => root.unmount());
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  }
});
