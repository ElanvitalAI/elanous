import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { WorkflowRunEvent } from '../../../../apps/pwa/src/nexus/client.js';
import type { SimWorldScenario } from '../types.js';

interface RenderNode {
  children: Array<RenderNode | string>;
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): RenderNode[];
  findAllByType(type: string): RenderNode[];
}

function text(node: RenderNode | string): string {
  return typeof node === 'string' ? node : node.children.map(text).join('');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-COST-BADGES-3',
  title: 'Render workflow node usage and scheduled monthly cost',
  async run(ctx) {
    const requirePwa = createRequire(resolve(import.meta.dir, '../../../../apps/pwa/package.json'));
    const { createElement } = requirePwa('react');
    const { QueryClient } = requirePwa('@tanstack/react-query');
    const { act, create } = requirePwa('react-test-renderer') as {
      act(fn: () => Promise<void>): Promise<void>;
      create(element: unknown): { root: RenderNode; unmount(): void };
    };
    // Load TSX at runtime so the root typecheck does not compile the PWA under its non-JSX config.
    const providerModule = '../../../../apps/pwa/src/nexus/hooks/use-nexus-context.tsx';
    const panelModule = '../../../../apps/pwa/src/components/workflows/NodeRunPanel.tsx';
    const { NexusProvider } = await import(providerModule);
    const { NodeRunPanel } = await import(panelModule);
    const selectedNode = 'n';
    const otherNode = `other-${ctx.seed}`;
    const unpricedNode = `unpriced-${ctx.seed}`;
    const fixture = join(ctx.universeRoot, 'canvas-node-events.json');
    await writeFile(fixture, JSON.stringify([
      { type: 'node_done', nodeId: selectedNode, result: {
        ok: true, output: 'synthetic output', durationMs: 3000, usage: { tokens: 3000 },
        cost: { subscriptionUsd: 0.25, apiUsd: 0.25, grantUsd: 0.5, usd: 1 },
      } },
      { type: 'node_done', nodeId: otherNode, result: {
        ok: true, output: 'other output', durationMs: 500, tokens: 500, usd: 0.5, billing: 'api',
      } },
      { type: 'node_done', nodeId: unpricedNode, result: { ok: true, output: 'plain output', durationMs: 1250 } },
    ]));
    const events = JSON.parse(await readFile(fixture, 'utf8')) as WorkflowRunEvent[];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
    queryClient.setQueryData(['nexus', 'workflow-pins', 'wf'], { workflow: 'wf', pins: {} });
    queryClient.setQueryData(['nexus', 'workflow-run-modes'], true);
    const calls: unknown[] = [];
    const client = {
      getWorkflowRuns: async () => ({ runs: [] }),
      runWorkflow: async (...args: unknown[]) => { calls.push(args); return { ok: true, mode: 'only' }; },
    };

    async function observe(nodeId: string, runEvents: WorkflowRunEvent[], automationRunsPerMonth?: number) {
      let view: ReturnType<typeof create> | undefined;
      try {
        await act(async () => {
          view = create(createElement(NexusProvider, { client, queryClient },
            createElement(NodeRunPanel, { workflowName: 'wf', nodeId, events: runEvents, readOnly: false, automationRunsPerMonth })));
        });
        const root = view!.root;
        const testButton = root.findAllByType('button').find(button => text(button) === '이 노드만 시험');
        if (nodeId === selectedNode && testButton?.props.disabled === false) {
          await act(async () => { await (testButton.props.onClick as () => void)(); });
        }
        return {
          badges: root.findAllByProps({ 'data-testid': 'node-usage-badges' }).map(text),
          automation: root.findAllByProps({ 'data-testid': 'automation-monthly-estimate' }).map(text),
          output: root.findAllByType('pre').map(text),
          buttons: root.findAllByType('button').map(text),
        };
      } finally {
        await act(async () => { view?.unmount(); });
      }
    }

    try {
      const scheduled = await observe(selectedNode, events.slice(0, 2), 22);
      const unscheduled = await observe(unpricedNode, events.slice(2));
      const unmeasured = await observe(unpricedNode, events.slice(2), 22);
      const actual = {
        scheduled,
        unscheduled,
        unmeasured: unmeasured.automation,
        calls,
      };
      const expected = {
        scheduled: {
          badges: ['시간 3.00초토큰 3,000비용 $1.00구독 $0.25 (25%)API $0.25 (25%)grant $0.50 (50%)'],
          automation: ['Automation 월간 추정 · 월 22회예상 비용 $33.00/월 · 77.00초 · 77,000 토큰구독 $5.50 (16.7%) · API $16.50 (50%) · grant $11.00 (33.3%)'],
          output: ['synthetic output'],
          buttons: ['이 노드만 시험', '실패 노드부터 다시', '이 출력 고정'],
        },
        unscheduled: {
          badges: ['시간 1.25초토큰 —비용 —'],
          automation: [],
          output: ['plain output'],
          buttons: ['이 노드만 시험', '실패 노드부터 다시', '이 출력 고정'],
        },
        unmeasured: ['Automation 월간 추정 · 월 22회예상 비용 —'],
        calls: [['wf', '', { onlyNode: 'n' }]],
      };
      ctx.recorder.event('pwa.canvas-cost-badges.render', actual);
      return JSON.stringify(actual) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, reason: 'Workflow node panel differs from the expected rendering', diff: JSON.stringify({ actual, expected }) };
    } finally {
      queryClient.clear();
    }
  },
}];
