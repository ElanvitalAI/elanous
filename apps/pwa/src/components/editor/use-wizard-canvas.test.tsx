import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { useWizardCanvas } from './use-wizard-canvas';
import { addNode, emptyGraph, toYaml } from './graph-canvas-model';
import type { GraphCanvasContext } from './GraphCanvasEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('a snapshot reads the selection reported in the same event, not the previous render', () => {
  let wizard!: ReturnType<typeof useWizardCanvas>;
  function Host() { wizard = useWizardCanvas(); return null; }
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(<Host />); });
  const graph = addNode(emptyGraph('draft'), { kind: 'agent', id: 'first' }).graph;
  const context: GraphCanvasContext = { graphId: graph.graphId, graph, yaml: toYaml(graph), valid: true, saved: false, selectedNodeIds: ['first'] };
  act(() => {
    wizard.onChange(context);
    expect(wizard.current()?.selectedNodeIds).toEqual(['first']);
  });
  act(() => { tree.unmount(); });
});
