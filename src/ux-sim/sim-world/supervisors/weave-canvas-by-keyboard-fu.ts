// WEAVE-CANVAS-BY-KEYBOARD-FU — exercise the shipped canvas with keyboard events only.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchEditorKey, mountEditor, type EditorDaemon } from '../../../../apps/pwa/src/components/editor/weave-play-editor-harness';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-CANVAS-BY-KEYBOARD-FU',
  title: 'Keyboard navigation, clearing, and output connection work in the weave canvas',
  async run(ctx) {
    mkdirSync(join(ctx.universeRoot, 'keyboard-canvas-device'), { recursive: true });
    const graphId = ctx.scenarioId.toLowerCase();
    const daemon: EditorDaemon = {
      graphId,
      yaml: `graph_id: ${graphId}\nentry_node: node-01\nterminal_nodes: [node-03]\nnodes:\n  - { node_id: node-01, kind: agent, recipe: cmd:one }\n  - { node_id: node-02, kind: agent, recipe: cmd:two }\n  - { node_id: node-03, kind: agent, recipe: cmd:three }\nedges:\n  - { from: node-02, to: node-03 }\n`,
      detail: { id: graphId, source: 'mine', editable: true, graph_hash: 'h', entry_node: 'node-01', terminal_nodes: ['node-03'], nodes: ['node-01', 'node-02', 'node-03'].map(node_id => ({ node_id, kind: 'agent', recipe: `cmd:${node_id}`, max_visits: 1 })), edges: [{ from: 'node-02', to: 'node-03' }] },
    };
    const editor = await mountEditor(null, daemon);
    try {
      const canvas = () => editor.root.findAll((node: any) => Array.isArray(node.props?.nodes) && typeof node.props?.onNodeClick === 'function')[0]!;
      assert.ok(canvas(), 'real ReactFlow canvas is present');
      await editor.clickCanvasNode('node-01');

      const moved = await dispatchEditorKey('ArrowDown');
      assert.equal(moved, true, 'ArrowRight is handled');
      assert.equal((canvas().props.nodes as any[]).find((node) => node.id === 'node-02')?.selected, true, 'ArrowRight selects node-02');
      ctx.recorder.event('keyboard.arrow', { from: 'node-01', to: 'node-02', mouse: false });

      const escaped = await dispatchEditorKey('Escape', { targetTag: 'DIV' });
      assert.equal(escaped, false, 'Escape preserves native default');
      assert.equal((canvas().props.nodes as any[]).some((node) => node.selected), false, 'Escape clears selection');
      ctx.recorder.event('keyboard.escape', { cleared: true, mouse: false });

      await editor.clickCanvasNode('node-01');
      const output = editor.root.findByProps({ 'aria-label': '연결 결과' });
      const beforeEdges = (canvas().props.edges as any[]).length;
      await output.props.onKeyDown({ key: 'Enter', preventDefault() {} });
      await editor.settle();
      const afterEdges = (canvas().props.edges as any[]).length;
      assert.equal(afterEdges, beforeEdges + 1, 'Enter adds one edge');
      assert.equal((canvas().props.edges as any[]).some((edge) => edge.source === 'node-01' && edge.target === 'node-02'), true, 'Enter connects output to node-02');
      ctx.recorder.event('keyboard.enter', { from: 'node-01', to: 'node-02', mouse: false });

      assert.equal(await dispatchEditorKey('ArrowRight', { targetTag: 'INPUT' }), false, 'ArrowRight is not hijacked in input');
      assert.equal(await dispatchEditorKey('Escape', { targetTag: 'TEXTAREA' }), false, 'Escape is not hijacked in textarea');
      ctx.recorder.event('keyboard.text-entry', { arrow: false, escape: false });
      return { ok: true };
    } finally {
      await editor.unmount();
    }
  },
}];
