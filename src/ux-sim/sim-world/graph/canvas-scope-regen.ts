import { scopeChip as createGraphScopeChip, outsideScopeCount } from '../../../graph-v2/author/scope-lock.js';
import type { SimWorldScenario } from '../types.js';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const source = `apiVersion: elanous.dev/graph/v2
graph: { id: scoped, version: 1.0.0, layer: flow, purpose: test }
entry: a
terminal: [done]
nodes:
  - { id: a, type: gate }
  - { id: b, type: gate }
edges:
  - { from: a, on: outcome, map: { approved: b, rejected: done } }
  - { from: b, to: done }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-SCOPE-REGEN',
  title: 'Scoped graph changes retain named boundary exits',
  async run(ctx) {
    const chip = createGraphScopeChip(source, ['a']);
    const modified = source.replace('id: b, type: gate', 'id: b, type: prompt');
    const count = outsideScopeCount(source, modified, chip.nodeIds);
    ctx.recorder.event('scope.result', { nodeIds: chip.nodeIds, boundaryEdges: chip.boundaryEdges, count });
    if (chip.nodeIds.join(',') !== 'a' || !chip.yaml.includes('approved: b') || !chip.yaml.includes('rejected: done') || chip.boundaryEdges.length !== 1 || count !== 1) {
      return { ok: false, reason: 'scope guard or boundary chip differs', diff: JSON.stringify({ count }) };
    }
    const chatPath = '../../../../apps/pwa/src/components/editor/GraphWizardChat.tsx';
    const modelPath = '../../../../apps/pwa/src/components/editor/graph-canvas-model.ts';
    const { GraphWizardChat } = await import(chatPath);
    const canvasPath = '../../../../apps/pwa/src/components/editor/GraphCanvasEditor.tsx';
    const hookPath = '../../../../apps/pwa/src/components/editor/use-wizard-canvas.ts';
    const { GraphCanvasEditor } = await import(canvasPath);
    const { useWizardCanvas } = await import(hookPath);
    const { fromYaml, toYaml } = await import(modelPath);
    const pwa = createRequire(resolve(import.meta.dir, '../../../../apps/pwa/package.json'));
    const React = pwa('react') as { createElement: (...args: any[]) => any; Fragment: unknown };
    const renderer = pwa('react-test-renderer') as { create: (...args: any[]) => any; act: (fn: () => unknown) => Promise<void> };
    const graph = fromYaml(`graph_id: scope-scene
entry_node: a
terminal_nodes: [done]
nodes:
  - { node_id: a, kind: agent, recipe: 'cmd:a' }
  - { node_id: b, kind: agent, recipe: 'cmd:b' }
edges:
  - { from: a, on: outcome, map: { approved: b, rejected: done } }
  - { from: b, to: done }
`);
    const yaml = toYaml(graph);
    const changed = toYaml({ ...graph, nodes: graph.nodes.map((node: { id: string }) => node.id === 'b' ? { ...node, recipe: 'cmd:outside' } : node) });
    let sent = '', currentYaml = '';
    let currentGraph = graph;
    let calls = 0;
    let finish!: (value: unknown) => void;
    const delayed = new Promise(resolve => { finish = resolve; });
    let root: any;
    const globals = globalThis as Record<string, unknown>;
    const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'ResizeObserver', 'requestAnimationFrame', 'SVGElement'] as const;
    const previous = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globals, key)]));
    const noop = () => {};
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    globals.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
    globals.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    globals.SVGElement = class {};
    globals.window = { setTimeout, clearTimeout, requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), cancelAnimationFrame: (id: number) => clearTimeout(id), addEventListener: noop, removeEventListener: noop, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) };
    function App() {
      const wizard = useWizardCanvas();
      return React.createElement(React.Fragment, null,
        React.createElement(GraphCanvasEditor, { palette: [], client: null, initialGraph: graph, replace: wizard.replace,
          onChange: (context: { yaml: string; graph: typeof graph }) => { currentYaml = context.yaml; currentGraph = context.graph; wizard.onChange(context); } }),
        React.createElement(GraphWizardChat, { current: wizard.current, laid: wizard.laid, onApply: wizard.apply, onRestore: wizard.restore,
          client: { graphWizard: async (body: { prompt: string }) => { sent = body.prompt; return ++calls === 1 ? { ok: true, yaml: changed, issues: [] } : await delayed; } } }));
    }
    const createNodeMock = () => ({ closest: () => null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, getRootNode: () => null, focus: noop, blur: noop, scrollTo: noop, addEventListener: noop, removeEventListener: noop, setAttribute: noop, getBoundingClientRect: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }), clientWidth: 1000, clientHeight: 600, offsetWidth: 1000, offsetHeight: 600, style: {} });
    try {
      await renderer.act(async () => { root = renderer.create(React.createElement(App), { createNodeMock }); });
      await renderer.act(async () => { root.root.findAll((node: { props: Record<string, unknown> }) => typeof node.props.onNodeClick === 'function' && Array.isArray(node.props.nodes))[0].props.onNodeClick({}, { id: 'a', type: 'canvas' }); });
      const selected = root.root.findAllByProps({ 'data-testid': 'active-scope-chip' }).length === 1;
      await renderer.act(async () => { root.root.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: '수정' } }); });
      await renderer.act(async () => { root.root.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(10); });
      const errors = root.root.findAllByProps({ 'data-tone': 'error' }).length;
      const preserved = currentYaml === yaml;
      await renderer.act(async () => { root.root.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: '선택 수정' } }); });
      await renderer.act(async () => { root.root.findByType('form').props.onSubmit({ preventDefault() {} }); await Bun.sleep(10); });
      await renderer.act(async () => { root.root.findAll((node: { props: Record<string, unknown> }) => typeof node.props.onNodesChange === 'function' && Array.isArray(node.props.nodes))[0].props.onNodesChange([{ type: 'position', id: 'b', position: { x: 713, y: 519 }, dragging: true }]); });
      await renderer.act(async () => { finish({ ok: true, yaml: yaml.replace('cmd:a', 'cmd:updated'), issues: [] }); await Bun.sleep(30); });
      const moved = currentGraph.nodes.find((node: { id: string }) => node.id === 'b');
      const positionPreserved = moved?.x === 713 && moved?.y === 519;
      const applied = currentGraph.nodes.find((node: { id: string }) => node.id === 'a')?.recipe === 'cmd:updated';
      ctx.recorder.event('scope.chat', { selected, preserved, errors, positionPreserved, applied, hasNodes: sent.includes('선택 범위 노드: a'), hasExit: sent.includes('approved') });
      if (!positionPreserved || !applied) return { ok: false, reason: 'delayed scoped reply overwrote moved position or was not applied', diff: JSON.stringify({ moved, applied }) };
      if (!selected || !preserved || errors !== 1 || !sent.includes('선택 범위 노드: a') || !sent.includes('approved')) return { ok: false, reason: 'chat scope was not enforced', diff: JSON.stringify({ selected, preserved, errors, sent }) };
    } finally {
      if (root) await renderer.act(async () => root.unmount());
      await Bun.sleep(850);
      for (const key of keys) { const descriptor = previous.get(key); if (descriptor) Object.defineProperty(globals, key, descriptor); else delete globals[key]; }
    }
    return { ok: true };
  },
}];
