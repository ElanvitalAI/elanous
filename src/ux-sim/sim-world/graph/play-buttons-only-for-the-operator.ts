import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAY-BUTTONS-ONLY-FOR-THE-OPERATOR',
  title: 'Graph Play is visible only to operators',
  async run(ctx) {
    const moduleUrl = new URL('../../../../apps/pwa/src/components/editor/play-operator-scene.ts', import.meta.url).href;
    const { exercisePlayOperator } = await import(moduleUrl) as { exercisePlayOperator: () => Promise<unknown> };
    const actual = await exercisePlayOperator();
    const expected = { unknown: 0, customer: { play: 0, panel: 0, ab: 0, graph: 'weave-play-demo' }, customerKeyRequests: 0, saves: 1, savedYaml: true,
      operator: { play: 1, ab: 1 }, operatorKeyRequests: 0, operatorPanel: 1, abRequests: 3, afterDemotion: { play: 0, panel: 0, ab: 0 } };
    const workflowUrl = new URL('../../../../apps/pwa/src/components/workflows/play-operator-workflow-scene.tsx', import.meta.url).href;
    const { exerciseWorkflowPlayOperator } = await import(workflowUrl) as { exerciseWorkflowPlayOperator: () => Promise<Record<string, unknown>> };
    const workflow = await exerciseWorkflowPlayOperator();
    const expectedWorkflow = { customer: { buttons: 0, draft: 1 }, customerKeyRequests: 0, operatorButtons: 1, operatorKeyRequests: 0,
      requests: 1, status: true, afterDemotion: 0, statusAfterDemotion: false };
    const { lastRequest, ...workflowVisible } = workflow;
    const request = lastRequest as { id?: string; body?: { weaveDraftId?: string; universe?: string } } | undefined;
    const requestOk = request?.id === 'draft-graph' && request.body?.weaveDraftId === 'draft-1' && request.body?.universe === 'sim';
    // Two independently mounted editor sessions use the same fake graph, not an identity refresh.
    const harnessUrl = new URL('../../../../apps/pwa/src/components/editor/weave-play-editor-harness.tsx', import.meta.url).href;
    const { mountEditor, FAKE_GRAPH_YAML, FAKE_GRAPH_DETAIL } = await import(harnessUrl);
    const { act } = await import(new URL('../../../../apps/pwa/node_modules/react-test-renderer/index.js', import.meta.url).href);
    const globals = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
    const hadWindow = 'window' in globals, priorWindow = globals.window;
    const hadAct = 'IS_REACT_ACT_ENVIRONMENT' in globals, priorAct = globals.IS_REACT_ACT_ENVIRONMENT;
    const priorFetch = globalThis.fetch;
    const saves: unknown[] = [];
    const daemon = { graphId: FAKE_GRAPH_DETAIL.id, yaml: FAKE_GRAPH_YAML, detail: FAKE_GRAPH_DETAIL, onSave: (body: unknown) => saves.push(body) };
    const sessions: Array<{ graph: unknown; play: number }> = [];
    let reopened: { graph: unknown; edited: number; old: number; intake: number; review: number } | undefined;
    try {
      for (const operator of [false, true]) {
        const editor = await mountEditor(null, daemon, async () => operator);
        try {
          sessions.push({ graph: editor.root.findAllByProps({ 'aria-label': '그래프 id' })[0]?.props.value, play: editor.all('weave.play.run').length });
          if (operator) {
            const node = editor.root.findAll((n: any) => typeof n.type === 'string' && n.props['data-testid'] === 'canvas-node-draft')[0]!;
            await act(async () => { node.props.onKeyDown({ key: 'Enter', preventDefault() {}, shiftKey: false, metaKey: false, ctrlKey: false }); });
            await editor.settle();
            const rename = editor.root.findAllByProps({ 'aria-label': '노드 id' })[0]!;
            await editor.change(rename, 'operator-edited');
            await act(async () => { rename.props.onBlur(); });
            await editor.settle();
            const canvas = editor.root.findAllByProps({ 'aria-label': '그래프 만들기' })[0]!;
            const { text } = await import(new URL('../../../../apps/pwa/src/components/editor/weave-play-test-harness.tsx', import.meta.url).href);
            await editor.click(canvas.findAll((n: any) => n.type === 'button' && text(n) === '저장')[0]!);
            await editor.settle(20);
          }
        } finally { await editor.unmount(); }
      }
      // Reopen from the actual save payload, as the fake daemon's persisted YAML.
      const saved = saves[0] as { yaml?: unknown } | undefined;
      if (typeof saved?.yaml !== 'string') throw new Error('operator save did not contain YAML');
      const reopenedEditor = await mountEditor(null, { ...daemon, yaml: saved.yaml }, async () => true);
      try {
        const count = (id: string) => reopenedEditor.root.findAll((n: any) => typeof n.type === 'string' && n.props['data-testid'] === `canvas-node-${id}`).length;
        reopened = { graph: reopenedEditor.root.findAllByProps({ 'aria-label': '그래프 id' })[0]?.props.value,
          edited: count('operator-edited'), old: count('draft'), intake: count('intake'), review: count('review') };
      } finally { await reopenedEditor.unmount(); }
    } finally {
      globalThis.fetch = priorFetch;
      if (hadWindow) globals.window = priorWindow; else delete globals.window;
      if (hadAct) globals.IS_REACT_ACT_ENVIRONMENT = priorAct; else delete globals.IS_REACT_ACT_ENVIRONMENT;
    }
    ctx.recorder.event('graph.play-operator.reopened', { reopened });
    if (JSON.stringify(reopened) !== JSON.stringify({ graph: 'weave-play-demo', edited: 1, old: 0, intake: 1, review: 1 })) {
      return { ok: false, reason: 'operator saved graph did not survive reopening', diff: JSON.stringify({ reopened }) };
    }
    ctx.recorder.event('graph.play-operator.sessions', { sessions, saves });
    if (JSON.stringify(sessions) !== JSON.stringify([{ graph: 'weave-play-demo', play: 0 }, { graph: 'weave-play-demo', play: 1 }]) || saves.length !== 1 || !JSON.stringify(saves[0]).includes('operator-edited')) {
      return { ok: false, reason: 'separate sessions or operator save mismatch', diff: JSON.stringify({ sessions, saves }) };
    }
    ctx.recorder.event('graph.play-operator', { actual, workflow });
    return JSON.stringify(actual) === JSON.stringify(expected) && JSON.stringify(workflowVisible) === JSON.stringify(expectedWorkflow) && requestOk
      ? { ok: true } : { ok: false, reason: 'operator visibility mismatch', diff: JSON.stringify({ actual, expected, workflow, expectedWorkflow, requestOk }) };
  },
}];
