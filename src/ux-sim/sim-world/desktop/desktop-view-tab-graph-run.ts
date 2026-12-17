import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateChatCard } from '../../../domains/chat-card.js';
import { createRequire } from 'node:module';
import {
  emptyViewTabState,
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
const { GraphRunTabPanel } = await import(viewModule);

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
      const path = join(ctx.universeRoot, 'run-ledger.json');
      writeFileSync(path, JSON.stringify(ledger));
      const result = validateChatCard({
        card: 'chat-card@1', kind: 'release-run', version: 1,
        source: { adapters: ['graph-runs'], at: '2026-12-09T00:00:00Z' },
        data: { value: 1 }, actions: [],
        opens: { view: 'graph-run', params: { runId: ledger.runId } },
      });
      if (!result.ok || !result.card.opens) return { ok: false, reason: 'release card open rejected', diff: JSON.stringify(result) };
      const open = result.card.opens;
      const dupOpen: ViewOpen = { view: 'graph-run', params: { runId: ledger.runId } };
      const renderPanel = (requests: unknown[]) => renderToStaticMarkup(
        createElement(GraphRunTabPanel, {
          requests,
          resolveRun: (req: ViewOpen) => req.params.runId === ledger.runId ? JSON.parse(readFileSync(path, 'utf8')) : null,
        }),
      );
      const html = renderPanel([open, dupOpen]);
      const nodeIds = [...html.matchAll(/data-graph-node="([^"]+)"/g)].map((m) => m[1]);
      const nodeStates = [...html.matchAll(/data-node-state="([^"]+)"/g)].map((m) => m[1]);
      const nodeColors = [...html.matchAll(/background-color:(#[a-f0-9]+)/g)].map((m) => m[1]);
      const currentFlags = [...html.matchAll(/data-node-current="([^"]+)"/g)].map((m) => m[1]);
      const edges = [...html.matchAll(/data-graph-edge="([^"]+)"/g)].map((m) => m[1]!.replace(/&gt;/g, '>'));

      const expectedNodes = ['plan', 'build', 'verify', 'publish'];
      const expectedStates = ['done', 'running', 'failed', 'waiting'];
      const expectedColors = ['#22c55e', '#3b82f6', '#ef4444', '#64748b'];
      const expectedCurrent = ['false', 'true', 'false', 'false'];
      const expectedEdges = ['plan->build', 'plan->verify', 'build->publish', 'verify->publish'];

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

      const renderedTabKeys = [...html.matchAll(/data-view-tab="([^"]+)"/g)].map((m) => m[1]);
      const highlighted = [...html.matchAll(/<li data-graph-node="([^"]+)"[^>]*aria-current="step"[^>]*ring-2/g)]
        .map((m) => m[1]);
      const malformedInputs: unknown[] = [
        null,
        { view: 'unknown-kind', params: { runId: ledger.runId } },
        { view: 'graph-run', params: { runId: '   ' } },
        { view: 'graph-run', params: { graph: 'release' } },
        { view: 'graph-run', params: { runId: {} } },
      ];
      const errorLines = malformedInputs.map((bad) => {
        const output = renderPanel([bad]);
        if (!viewOpenErrors(bad).length || output.match(/role="alert"/g)?.length !== 1) return null;
        return stripTags(output);
      });

      const actual = {
        nodeIds,
        nodeStates,
        nodeColors,
        currentFlags,
        highlighted,
        edges,
        sameTabKey: key1 === key2,
        dedupCreatedSecond: secondTab.created,
        dedupTabCount: secondTab.state.tabs.length,
        renderedTabKeys,
        selected: html.includes('aria-selected="true"'),
        errorLines,
      };
      const expected = {
        nodeIds: expectedNodes,
        nodeStates: expectedStates,
        nodeColors: expectedColors,
        currentFlags: expectedCurrent,
        highlighted: ['build'],
        edges: expectedEdges,
        sameTabKey: true,
        dedupCreatedSecond: false,
        dedupTabCount: 1,
        renderedTabKeys: [`graph-run?runId=run-2026-12-09-s${ctx.seed}`],
        selected: true,
        errorLines: [
          'Cannot open view: opens',
          'Cannot open view: opens.view',
          'Cannot open view: opens.params: runId',
          'Cannot open view: opens.params: run',
          'Cannot open view: opens.params',
        ],
      };
      ctx.recorder.event('desktop.view-tab.graph-run', { actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return { ok: false, reason: 'graph-run view tab contract mismatch', diff: JSON.stringify({ actual, expected }) };
      }
      return { ok: true };
    },
  },
];
