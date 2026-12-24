// PALETTE-PROVIDER-PICKER: installed plugins declaring the same kind remain visible to the real palette API.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parse } from 'yaml';
import { handleGraphKindsGet } from '../../../nexus/api/graph-kinds.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PALETTE-PROVIDER-PICKER',
  title: 'Multiple installed providers reach the palette',
  engines: ['graph'],
  async run(ctx) {
    for (const name of ['alpha', 'beta', 'gamma']) {
      const source = join(ctx.universeRoot, 'plugins', 'local', name, '1.0.0');
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'plugin.json'), JSON.stringify({
        id: name, version: '1.0.0', license: 'MIT',
        extensions: { 'ai.elanous': { nodes: [{ schema: 'node-decl@1', node: {
          id: 'media/generate', palette: 'generate', call: { kind: 'skill', ref: 'media/generate' },
        } }] } },
      }));
    }
    const response = handleGraphKindsGet(new Request('http://sim.invalid/v1/graph/kinds?graph=harness'), { noAuth: true }, ctx.universeRoot);
    const data = await response.json() as { kinds: { kind: string; plugin: string | null }[] };
    const providers = data.kinds.filter(row => row.kind === 'media/generate').map(row => row.plugin).sort();
    ctx.recorder.event('graph.palette-providers', { providers });
    if (JSON.stringify(providers) !== JSON.stringify(['alpha', 'beta', 'gamma'])) return { ok: false, reason: 'Expected three installed providers', diff: JSON.stringify(providers) };

    const pwa = createRequire(resolve(import.meta.dir, '../../../../apps/pwa/package.json'));
    const React = pwa('react');
    const { create, act } = pwa('react-test-renderer');
    const { GraphCanvasEditor } = pwa('./src/components/editor/GraphCanvasEditor.tsx');
    const { fromYaml } = pwa('./src/components/editor/graph-canvas-model.ts');
    const source = `apiVersion: elanous.dev/graph/v2\ngraph: { id: provider-test, version: 1.0.0, layer: flow, purpose: test }\nentry: image\nterminal: [done]\nnodes:\n  - id: image\n    type: media/generate\n    with: { size: square }\nedges: []\n`;
    let yaml = '';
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
    const createNodeMock = () => ({ closest: () => null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, getRootNode: () => null, focus: noop, blur: noop, scrollTo: noop, addEventListener: noop, removeEventListener: noop, setAttribute: noop, getBoundingClientRect: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }), clientWidth: 1000, clientHeight: 600, offsetWidth: 1000, offsetHeight: 600, style: {} });
    try {
      await act(async () => { root = create(React.createElement(GraphCanvasEditor, { palette: data.kinds, client: null, initialGraph: fromYaml(source), onChange: (context: { yaml: string }) => { yaml = context.yaml; } }), { createNodeMock }); });
      await act(async () => { root.root.findAll((node: { props: Record<string, unknown> }) => typeof node.props.onNodeClick === 'function' && Array.isArray(node.props.nodes))[0].props.onNodeClick({}, { id: 'image', type: 'canvas' }); });
      const picker = root.root.findByProps({ 'aria-label': 'Provider' });
      const options = picker.findAllByType('option').map((option: { props: { value: string } }) => option.props.value);
      if (JSON.stringify(options) !== JSON.stringify(['', 'alpha', 'beta', 'gamma'])) return { ok: false, reason: 'Picker must show all three providers', diff: JSON.stringify(options) };
      await act(async () => { picker.props.onChange({ target: { value: 'beta' } }); });
      const saved = parse(yaml) as { nodes: Array<{ with: Record<string, unknown> }> };
      ctx.recorder.event('graph.palette-selection', { options, config: saved.nodes[0]?.with });
      if (saved.nodes[0]?.with?.provider !== 'beta' || saved.nodes[0]?.with?.size !== 'square') return { ok: false, reason: 'Selected provider must persist in YAML', diff: yaml };

    } finally {
      if (root) await act(async () => root.unmount());
      await Bun.sleep(850);
      for (const key of keys) { const descriptor = previous.get(key); if (descriptor) Object.defineProperty(globals, key, descriptor); else delete globals[key]; }
    }
    return { ok: true };
  },
}];
