// WEAVE-CANVAS-OPENS-OPS — drive the shipped GraphCanvasEditor with a fake client.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const sourceYaml = (): string => {
  const nodes = Array.from({ length: 69 }, (_, index) => {
    const id = `op-${String(index + 1).padStart(2, '0')}`;
    const recipe = index === 0 ? 'handler:ops-observe' : index % 2 === 0 ? 'cmd:ops-step' : 'handler:ops-check';
    return `  - { id: ${id}, type: agent, recipe: '${recipe}', max_visits: 1 }`;
  }).join('\n');
  const edges = Array.from({ length: 68 }, (_, index) => `  - { from: op-${String(index + 1).padStart(2, '0')}, to: op-${String(index + 2).padStart(2, '0')} }`).join('\n');
  return `apiVersion: elanous.dev/graph/v2\ngraph:\n  id: operations-canvas-evidence\n  version: 1.0.0\n  layer: flow\n  purpose: Operations canvas evidence\nloop:\n  owner: OP\n  trigger: { cron: '0 9 * * *', events: [manual] }\nentry: op-01\nterminal: [op-69]\nnodes:\n${nodes}\nedges:\n${edges}\n`;
};

function textOf(node: any): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || !Array.isArray(node.children)) return '';
  return node.children.map(textOf).join('');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-CANVAS-OPENS-OPS',
  title: 'Operations weave opens with metadata and preserves bytes',
  async run(ctx) {
    const globals = globalThis as Record<string, unknown>;
    const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'ResizeObserver', 'requestAnimationFrame', 'SVGElement'] as const;
    const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globals, key)]));
    const noop = () => {};
    let root: any;
    try {
      globals.IS_REACT_ACT_ENVIRONMENT = true;
      globals.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
      globals.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      globals.SVGElement = class {};
      globals.window = { setTimeout, clearTimeout, requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout, addEventListener: noop, removeEventListener: noop, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) };
      const canvasPath = '../../../../apps/pwa/src/components/editor/GraphCanvasEditor.tsx';
      const { GraphCanvasEditor } = await import(canvasPath);
      const pwa = createRequire(resolve(import.meta.dir, '../../../../apps/pwa/package.json'));
      const React = pwa('react') as { createElement: (...args: any[]) => any };
      const renderer = pwa('react-test-renderer') as { create: (...args: any[]) => any; act: (fn: () => unknown) => Promise<void> };
      const palette = [
        { graph: 'harness', kind: 'agent', plugin: null, description: 'agent', schema: {}, core: true },
      ];
      const yaml = sourceYaml();
      const graphDir = join(ctx.universeRoot, 'graphs');
      mkdirSync(graphDir, { recursive: true });
      const graphFile = join(graphDir, 'operations-canvas-evidence.yaml');
      writeFileSync(graphFile, yaml);
      let applied = 0;
      const client = {
        getRunGraphs: async () => ({ graphs: [{ id: 'operations-canvas-evidence', source: 'mine' }] }),
        getRunGraphYaml: async () => ({ id: 'operations-canvas-evidence', source: 'mine', editable: true, yaml: readFileSync(graphFile, 'utf8') }),
        applyGraphV2: async (_id: string, body: { baseYaml: string; nextYaml: string }) => {
          assert.equal(body.baseYaml, readFileSync(graphFile, 'utf8'));
          applied++;
          writeFileSync(graphFile, body.nextYaml);
          return { hash: 'fake-hash' };
        },
        putGraphV2Layout: async () => ({}),
      };
      let context: any = null;
      const nodeMock = () => ({ closest: () => null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, getRootNode: () => null, focus: noop, blur: noop, scrollTo: noop, addEventListener: noop, removeEventListener: noop, setAttribute: noop, getBoundingClientRect: () => ({ width: 1200, height: 700, top: 0, left: 0, right: 1200, bottom: 700, x: 0, y: 0 }), clientWidth: 1200, clientHeight: 700, offsetWidth: 1200, offsetHeight: 700, style: {} });
      await renderer.act(async () => {
        root = renderer.create(React.createElement(GraphCanvasEditor, { palette, client, onChange: (value: unknown) => { context = value; } }), { createNodeMock: nodeMock });
      });
      await renderer.act(async () => {
        root.root.findByProps({ 'aria-label': '그래프 불러오기' }).props.onChange({ target: { value: 'operations-canvas-evidence' } });
      });
      assert.ok(context, 'canvas must report its loaded context');
      const summary = root.root.findByProps({ 'data-testid': 'operations-weave-summary' });
      const summaryText = textOf(summary);
      assert.match(summaryText, /Owner: OP/);
      assert.match(summaryText, /Trigger: \{"cron":"0 9 \* \* \*","events":\["manual"\]\}/);
      assert.match(summaryText, /Handlers: ops-observe, ops-check/);
      assert.match(summaryText, /Commands: ops-step/);
      assert.equal(textOf(root.root.findByProps({ 'data-testid': 'operations-owner' })), 'Owner: OP');
      assert.equal(textOf(root.root.findByProps({ 'data-testid': 'operations-handlers' })), 'Handlers: ops-observe, ops-check');
      assert.equal(textOf(root.root.findByProps({ 'data-testid': 'operations-commands' })), 'Commands: ops-step');
      ctx.recorder.event('canvas.operations.summary', { owner: 'OP', trigger: 'cron+manual', handlers: 2, commands: 1 });

      // Move a card (layout-only edit), then use the real save button and inspect the fake device's file.
      assert.equal(context.yaml, yaml);
      const flow = root.root.findAll((node: any) => typeof node.props?.onNodesChange === 'function' && Array.isArray(node.props?.nodes) && node.props?.fitViewOptions)[0];
      assert.ok(flow, 'real ReactFlow canvas is present');
      const first = context.graph.nodes[0];
      await renderer.act(async () => {
        flow.props.onNodesChange([{ id: 'op-01', type: 'position', position: { x: first.x + 20, y: first.y + 20 }, dragging: true }]);
      });
      const save = root.root.findAll((node: any) => node.type === 'button' && textOf(node) === '저장')[0];
      assert.ok(save && !save.props.disabled, 'layout change enables save');
      await renderer.act(async () => { save.props.onClick(); });
      assert.equal(applied, 1, 'save enters the real v2 apply path once');
      assert.equal(readFileSync(graphFile, 'utf8'), yaml);
      ctx.recorder.event('canvas.round-trip.bytes', { preserved: true });

      const cards = root.root.findAll((node: any) => node.props?.['data-testid']?.startsWith('canvas-node-'));
      assert.equal(cards.length, 69);
      assert.equal(new Set(cards.map((node: any) => node.props['data-testid'])).size, 69);
      assert.ok(context.graph.nodes.every((node: any) => Number.isFinite(node.x) && Number.isFinite(node.y)), 'all nodes have readable layout coordinates');
      assert.equal(flow.props.fitViewOptions.minZoom, 0.85, 'large graph is not shrunk below readable zoom');
      ctx.recorder.event('canvas.graph.readable', { nodes: 69, cards: 69, minZoom: 0.85 });
      return { ok: true };
    } finally {
      if (root?.unmount) root.unmount();
      for (const key of keys) {
        const descriptor = previous.get(key);
        if (descriptor) Object.defineProperty(globals, key, descriptor);
        else delete globals[key];
      }
    }
  },
}];
