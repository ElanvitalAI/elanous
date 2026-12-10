import { createRequire } from 'node:module';
import {
  emptyViewTabState,
  graphRunFromLedger,
  openViewTab,
  viewOpenErrors,
  viewTabKey,
  type GraphRunLedgerFixture,
  type ViewOpen,
} from '../../../domains/view-contract.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as {
  createElement: (component: unknown, props: object) => unknown;
};
const { renderToStaticMarkup } = requirePwa('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};

const viewModule = '../../../../apps/pwa/src/components/views/GraphRunView.tsx';
const { GRAPH_NODE_TONE, GraphRunTabPanel, GraphRunView } = await import(viewModule);

function makeLedgerFixture(seed: number): GraphRunLedgerFixture {
  const runId = `run-2026-12-09-s${seed}`;
  return {
    graph: 'release',
    runId,
    mode: 'live',
    done: false,
    nodes: [
      { id: 'plan', group: 'L-1', state: 'done', durationMin: 1, lastLine: 'plan ok' },
      { id: 'build', group: 'L-2', state: 'running', lastLine: 'compiling' },
      {
        id: 'verify',
        group: 'L-2',
        state: 'failed',
        lastLine: '1 test failed',
        logRef: `eln graph logs ${runId} --node verify`,
      },
      { id: 'publish', group: 'L-3', state: 'waiting', needs: ['build', 'verify'] },
    ],
    edges: [
      ['plan', 'build'],
      ['plan', 'verify'],
      ['build', 'publish'],
      ['verify', 'publish'],
    ],
  };
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, '').trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-VIEW-TAB-GRAPH-RUN',
    title: 'view@1 graph-run center tab renders nodes, edges, colors, current node, deduplicates tabs, and formats errors',
    async run(ctx) {
      const ledger = makeLedgerFixture(ctx.seed);
      const open: ViewOpen = { view: 'graph-run', params: { runId: ledger.runId } };
      const openErrs = viewOpenErrors(open);
      if (openErrs.length !== 0) {
        return { ok: false, reason: 'valid graph-run ViewOpen produced errors', diff: JSON.stringify(openErrs) };
      }

      const model = graphRunFromLedger(ledger);
      const html = renderToStaticMarkup(createElement(GraphRunView, { open, run: model }));
      const nodeIds = [...html.matchAll(/data-graph-node="([^"]+)"/g)].map((m) => m[1]);
      const nodeStates = [...html.matchAll(/data-node-state="([^"]+)"/g)].map((m) => m[1]);
      const nodeColors = [...html.matchAll(/data-node-color="([^"]+)"/g)].map((m) => m[1]);
      const currentFlags = [...html.matchAll(/data-node-current="([^"]+)"/g)].map((m) => m[1]);
      const edges = [...html.matchAll(/data-graph-edge="([^"]+)"/g)].map((m) => m[1]!.replace(/&gt;/g, '>'));

      const expectedNodes = ['plan', 'build', 'verify', 'publish'];
      const expectedStates = ['done', 'running', 'failed', 'waiting'];
      const expectedColors = [
        GRAPH_NODE_TONE.done.color,
        GRAPH_NODE_TONE.running.color,
        GRAPH_NODE_TONE.failed.color,
        GRAPH_NODE_TONE.waiting.color,
      ];
      const expectedCurrent = ['false', 'true', 'false', 'false'];
      const expectedEdges = ['plan->build', 'plan->verify', 'build->publish', 'verify->publish'];

      const dupOpen: ViewOpen = { view: 'graph-run', params: { runId: ledger.runId } };
      const key1 = viewTabKey(open);
      const key2 = viewTabKey(dupOpen);
      const firstTab = openViewTab(emptyViewTabState(), open);
      if (!firstTab.ok) {
        return { ok: false, reason: 'first openViewTab failed', diff: JSON.stringify(firstTab) };
      }
      const secondTab = openViewTab(firstTab.state, dupOpen);
      if (!secondTab.ok) {
        return { ok: false, reason: 'second openViewTab failed', diff: JSON.stringify(secondTab) };
      }

      const panelHtml = renderToStaticMarkup(
        createElement(GraphRunTabPanel, {
          requests: [open, dupOpen],
          resolveRun: (req: ViewOpen) => (req.params.runId === ledger.runId ? ledger : null),
        }),
      );
      const renderedTabKeys = [...panelHtml.matchAll(/data-view-tab="([^"]+)"/g)].map((m) => m[1]);
      const panelNodeCount = [...panelHtml.matchAll(/data-graph-node="([^"]+)"/g)].length;

      const malformedInputs: unknown[] = [
        null,
        { view: 'unknown-kind', params: { runId: ledger.runId } },
        { view: 'graph-run', params: { runId: '   ' } },
        { view: 'graph-run', params: { graph: 'release' } },
      ];
      const errorChecks: Array<{ hasErrors: boolean; rejected: boolean; singleLine: boolean }> = [];
      for (const bad of malformedInputs) {
        const errs = viewOpenErrors(bad);
        const tabRes = openViewTab(emptyViewTabState(), bad);
        const errHtml = renderToStaticMarkup(createElement(GraphRunView, { open: bad, run: ledger }));
        const hasAlert = errHtml.includes('role="alert"');
        const alertText = stripTags(errHtml);
        const singleLine =
          hasAlert &&
          alertText.length !== 0 &&
          !/[\r\n]/.test(alertText) &&
          !tabRes.ok &&
          tabRes.errorLine.trim().length !== 0 &&
          !/[\r\n]/.test(tabRes.errorLine);
        errorChecks.push({ hasErrors: errs.length !== 0, rejected: !tabRes.ok, singleLine });
      }

      const actual = {
        nodeIds,
        nodeStates,
        nodeColors,
        currentFlags,
        hasAriaCurrentStep: html.includes('aria-current="step"'),
        edges,
        sameTabKey: key1 === key2,
        dedupCreatedSecond: secondTab.created,
        dedupTabCount: secondTab.state.tabs.length,
        renderedTabKeys,
        panelNodeCount,
        allErrorsSingleLine: errorChecks.every((c) => c.hasErrors && c.rejected && c.singleLine),
      };
      const expected = {
        nodeIds: expectedNodes,
        nodeStates: expectedStates,
        nodeColors: expectedColors,
        currentFlags: expectedCurrent,
        hasAriaCurrentStep: true,
        edges: expectedEdges,
        sameTabKey: true,
        dedupCreatedSecond: false,
        dedupTabCount: 1,
        renderedTabKeys: [key1],
        panelNodeCount: 4,
        allErrorsSingleLine: true,
      };
      ctx.recorder.event('desktop.view-tab.graph-run', { actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return { ok: false, reason: 'graph-run view tab contract mismatch', diff: JSON.stringify({ actual, expected }) };
      }
      return { ok: true };
    },
  },
];
