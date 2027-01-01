// WEAVE-EDITOR-COMFORT-REST-C2 — A person builds a five node weave with the keyboard only
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

function textOf(node: any): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || !Array.isArray(node.children)) return '';
  return node.children.map(textOf).join('');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-EDITOR-COMFORT-REST-C2',
    title: 'A person builds a five node weave with the keyboard only',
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
        globals.window = {
          setTimeout,
          clearTimeout,
          requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
          cancelAnimationFrame: clearTimeout,
          addEventListener: noop,
          removeEventListener: noop,
          devicePixelRatio: 1,
          matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
        };

        const canvasPath = '../../../../apps/pwa/src/components/editor/GraphCanvasEditor.tsx';
        const { GraphCanvasEditor } = await import(canvasPath);
        const pwa = createRequire(resolve(import.meta.dir, '../../../../apps/pwa/package.json'));
        const React = pwa('react') as { createElement: (...args: any[]) => any };
        const renderer = pwa('react-test-renderer') as { create: (...args: any[]) => any; act: (fn: () => unknown) => Promise<void> };

        const palette = [
          { graph: 'harness', kind: 'agent', plugin: null, description: 'agent', schema: {}, core: true },
          { graph: 'harness', kind: 'gate', plugin: null, description: 'gate', schema: {}, core: true },
        ];

        let context: any = null;
        const nodeMock = () => ({
          closest: () => null,
          querySelector: () => null,
          querySelectorAll: () => [],
          contains: () => false,
          getRootNode: () => null,
          focus: noop,
          blur: noop,
          scrollTo: noop,
          addEventListener: noop,
          removeEventListener: noop,
          setAttribute: noop,
          getBoundingClientRect: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }),
          clientWidth: 1000,
          clientHeight: 600,
          offsetWidth: 1000,
          offsetHeight: 600,
          style: {},
        });

        await renderer.act(async () => {
          root = renderer.create(
            React.createElement(GraphCanvasEditor, {
              palette,
              client: null,
              onChange: (value: unknown) => { context = value; },
            }),
            { createNodeMock: nodeMock },
          );
        });

        const byAria = (label: string) => {
          const matches = root.root.findAll((node: any) => node.props?.['aria-label'] === label);
          assert.ok(matches.length > 0, `missing element with aria-label "${label}"`);
          return matches[0]!;
        };

        const cardOf = (id: string) => {
          const matches = root.root.findAll((node: any) => node.props?.['data-testid'] === `canvas-node-${id}`);
          assert.ok(matches.length > 0, `missing canvas node card "${id}"`);
          return matches[0]!;
        };

        // 1. Set graph id via keyboard input.
        const graphIdInput = byAria('그래프 id');
        assert.notEqual(graphIdInput.props.tabIndex, -1, 'graph id input must be focusable');
        await renderer.act(async () => {
          graphIdInput.props.onChange({ target: { value: 'five-node-weave' } });
        });

        // 2. Create 5 nodes via keyboard-accessible palette buttons (Enter/Space on <button>).
        const addAgentBtn = byAria('AI agent 노드 추가');
        assert.equal(addAgentBtn.type, 'button', 'palette add control must be a native button');
        assert.notEqual(addAgentBtn.props.disabled, true, 'palette add button must be enabled');
        for (let i = 0; i < 4; i++) {
          await renderer.act(async () => { addAgentBtn.props.onClick(); });
        }
        const addGateBtn = byAria('Checkpoint 노드 추가');
        assert.equal(addGateBtn.type, 'button', 'gate palette add control must be a native button');
        await renderer.act(async () => { addGateBtn.props.onClick(); });

        const expectedIds = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'gate-1'];
        assert.deepEqual(context.graph.nodes.map((n: any) => n.id), expectedIds, '5 nodes created');
        ctx.recorder.event('weave.keyboard.nodes_created', { count: context.graph.nodes.length, ids: expectedIds });

        // 3. Select each source node using ONLY keyboard (tabIndex=0 + Enter/Space) and connect to the next node via NodePanel.
        const pairs: Array<[string, string, 'Enter' | ' ']> = [
          ['agent-1', 'agent-2', 'Enter'],
          ['agent-2', 'agent-3', ' '],
          ['agent-3', 'agent-4', 'Enter'],
          ['agent-4', 'gate-1', ' '],
        ];
        for (const [fromId, toId, key] of pairs) {
          const card = cardOf(fromId);
          assert.equal(card.props.tabIndex, 0, `canvas node ${fromId} must be keyboard focusable (tabIndex=0)`);
          assert.equal(card.props.role, 'button', `canvas node ${fromId} must have role="button"`);
          assert.equal(typeof card.props.onKeyDown, 'function', `canvas node ${fromId} must handle onKeyDown`);

          await renderer.act(async () => {
            card.props.onKeyDown({
              key,
              preventDefault: noop,
              shiftKey: false,
              metaKey: false,
              ctrlKey: false,
            });
          });

          const propsPanel = byAria('속성');
          assert.ok(textOf(propsPanel).includes(`노드 ${fromId}`), `selecting ${fromId} with "${key}" must open its NodePanel`);

          const targetSelect = byAria('연결할 노드');
          assert.equal(targetSelect.type, 'select', 'target selector must be a native <select>');
          await renderer.act(async () => {
            targetSelect.props.onChange({ target: { value: toId } });
          });

          const connectBtns = propsPanel.findAll((n: any) => n.type === 'button' && textOf(n).trim() === '연결');
          assert.ok(connectBtns.length > 0, 'connect button must be present in NodePanel');
          await renderer.act(async () => {
            connectBtns[0]!.props.onClick();
          });
        }

        // 4. Select gate-1 with keyboard and mark it as terminal via keyboard checkbox.
        const gateCard = cardOf('gate-1');
        assert.equal(gateCard.props.tabIndex, 0, 'terminal candidate gate-1 must be keyboard focusable');
        await renderer.act(async () => {
          gateCard.props.onKeyDown({ key: 'Enter', preventDefault: noop, shiftKey: false, metaKey: false, ctrlKey: false });
        });
        const terminalCheckbox = byAria('끝 노드');
        assert.equal(terminalCheckbox.type, 'input', 'terminal toggle must be a native checkbox');
        await renderer.act(async () => {
          terminalCheckbox.props.onChange({ target: { checked: true } });
        });

        // 5. Verify final 5-node weave graph structure and validity.
        const expectedEdges = [
          { from: 'agent-1', to: 'agent-2', outcome: 'ok' },
          { from: 'agent-2', to: 'agent-3', outcome: 'ok' },
          { from: 'agent-3', to: 'agent-4', outcome: 'ok' },
          { from: 'agent-4', to: 'gate-1', outcome: 'ok' },
        ];
        assert.deepEqual(context.graph.edges, expectedEdges, 'all 4 connecting edges must be present');
        assert.equal(context.graph.entry, 'agent-1', 'entry node must be agent-1');
        assert.deepEqual(context.graph.terminals, ['gate-1'], 'terminal node must be gate-1');
        assert.equal(context.valid, true, 'five-node weave built via keyboard must be locally valid');

        ctx.recorder.event('weave.keyboard.built', {
          graphId: context.graphId,
          nodes: context.graph.nodes.length,
          edges: context.graph.edges.length,
          valid: context.valid,
        });
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 0, timeMs: 1 });
        return { ok: true };
      } finally {
        try {
          if (root) await rendererActUnmount(root);
        } catch {
          // best-effort unmount
        }
        for (const key of keys) {
          const desc = previous.get(key);
          if (desc) Object.defineProperty(globals, key, desc);
          else delete globals[key];
        }
      }
    },
  },
];

async function rendererActUnmount(root: any): Promise<void> {
  const pwa = createRequire(resolve(import.meta.dir, '../../../../apps/pwa/package.json'));
  const renderer = pwa('react-test-renderer') as { act: (fn: () => unknown) => Promise<void> };
  await renderer.act(async () => { root.unmount(); });
}
