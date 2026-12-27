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
    ctx.recorder.event('graph.play-operator', { actual, workflow });
    return JSON.stringify(actual) === JSON.stringify(expected) && JSON.stringify(workflowVisible) === JSON.stringify(expectedWorkflow) && requestOk
      ? { ok: true } : { ok: false, reason: 'operator visibility mismatch', diff: JSON.stringify({ actual, expected, workflow, expectedWorkflow, requestOk }) };
  },
}];
