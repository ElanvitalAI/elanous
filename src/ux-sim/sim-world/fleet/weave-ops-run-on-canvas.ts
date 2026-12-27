import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { graphRunFeedLedger, graphRunFeedList } from '../../../nexus/api/graph-run-feed.js';
import type { GraphRunState } from '../../../graph-runner/runner.js';
import type { GraphEvent } from '../../../graph-runner/graph-events.js';
import type { SimWorldScenario } from '../types.js';

const pwa = join(import.meta.dir, '../../../../apps/pwa');
const requirePwa = createRequire(join(pwa, 'package.json'));

const emptyRecordScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-OPS-RUN-ON-CANVAS',
  title: 'An empty run record on the operations canvas',
  async run(ctx) {
    const { createElement } = requirePwa('react');
    const { create, act } = requirePwa('react-test-renderer');
    const { QueryClient } = requirePwa('@tanstack/react-query');
    const { NexusProvider } = await import(join(pwa, 'src/nexus/hooks/use-nexus-context.tsx'));
    const { RunGraphView } = await import(join(pwa, 'src/components/workflows/RunGraphView.tsx'));
    const graphId = ctx.scenarioId;
    const nodeId = `${ctx.scenarioId}-node`;
    const graph = { id: graphId, source: 'core', editable: false, graph_hash: 'v1', entry_node: nodeId, terminal_nodes: [], nodes: [{ node_id: nodeId, kind: 'agent', recipe: 'run', max_visits: 1 }], edges: [] };
    const fixture = join(ctx.universeRoot, 'empty-run.json');
    await Bun.write(fixture, JSON.stringify({ runId: 'empty', graphId, graphVersion: 'v1', status: 'failed', steps: [], maps: {}, organRefs: {} }));
    const at = '2026-12-26T00:00:00.000Z';
    const failed = { graphId, runId: 'latest', status: 'failed', startedAt: at, nodes: [{ nodeId, ok: false, executed: true, exit: 1, error: 'The inventory service is unavailable.' }] } as GraphRunState;
    const empty = { ...failed, runId: 'empty', startedAt: '2026-12-25T00:00:00.000Z', nodes: [] };
    const events = [
      { type: 'node-arrival', sequence: 1, data: { nodeId, visit: 1 } },
      { type: 'node-leave', sequence: 2, data: { nodeId, outcome: 'fail', reason: 'terminal' } },
    ].map(e => ({ ...e, graphId, runId: 'latest', source: { kind: 'node', nodeId }, emittedAt: at, eventId: `${graphId}:latest:${e.sequence}` })) as GraphEvent[];
    await Bun.write(join(ctx.universeRoot, 'runs.json'), JSON.stringify({ runs: [empty, failed], events }));
    const client = {
      baseUrl: 'http://localhost',
      getRunGraphs: async () => ({ graphs: [{ ...graph, nodeCount: 1 }] }),
      getRunGraph: async () => graph,
      getRunGraphFlat: async () => graph,
      getGraphRunFeed: async () => ({ runs: graphRunFeedList((await Bun.file(join(ctx.universeRoot, 'runs.json')).json()).runs, graphId) }),
      getGraphRunFeedRun: async (_id: string, runId: string) => {
        if (runId === 'empty') return { ledger: await Bun.file(fixture).json() };
        const data = await Bun.file(join(ctx.universeRoot, 'runs.json')).json();
        return { ledger: graphRunFeedLedger(data.runs[1], data.events) };
      },
    };
    const globals = globalThis as Record<string, unknown>;
    const previous = { window: globals.window, act: globals.IS_REACT_ACT_ENVIRONMENT };
    const noop = () => {};
    globals.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: true, addEventListener: noop, removeEventListener: noop }) };
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let view: ReturnType<typeof create> | undefined;
    try {
      await act(async () => { view = create(createElement(NexusProvider, { client, queryClient: queries }, createElement(RunGraphView, { palette: [] }))); });
      const flow = () => view!.root.findAll((n: { props: Record<string, unknown> }) => Array.isArray(n.props.nodes) && n.props.nodesDraggable === false)[0];
      const settle = async (ready: () => boolean) => {
        for (let i = 0; i < 50; i++) {
          await act(async () => { await Bun.sleep(10); });
          try { if (ready()) return; } catch { /* queries still loading */ }
        }
        assert.fail('Canvas did not show the selected run');
      };
      await settle(() => flow()?.props.nodes[0]?.data.run?.state === 'failed');
      const picker = () => view!.root.findByProps({ 'aria-label': '지난 런 되감기' });
      assert.deepEqual(picker().findAllByType('option').map((n: { children: unknown[] }) => n.children.join('')), ['latest · 2026-12-26T00:00:00.000Z', 'empty · 2026-12-25T00:00:00.000Z']);
      assert.equal(flow().props.nodes[0].id, nodeId);
      assert.equal(flow().props.nodes[0].data.run.state, 'failed');
      const { renderToStaticMarkup } = requirePwa('react-dom/server');
      const data = { ...flow().props.nodes[0].data, inputHandles: [], outputHandles: [] };
      const html = renderToStaticMarkup(createElement(flow().props.nodeTypes.run, { id: nodeId, data }));
      assert.ok(html.includes('The inventory service is unavailable.'), 'stopped node must show its recorded reason');
      await act(async () => picker().props.onChange({ target: { value: '1' } }));
      await settle(() => view!.root.findAllByProps({ role: 'status' }).some((n: { children: unknown[] }) => n.children.includes('This run has no recorded steps.')));
      assert.equal(view!.root.findAllByProps({ role: 'status' }).some((n: { children: unknown[] }) => n.children.includes('This run has no recorded steps.')), true, 'empty run must say it has no recorded steps');
      ctx.recorder.event('canvas.empty-record', { shown: true });
      return { ok: true };
    } finally {
      await act(async () => view?.unmount());
      queries.clear();
      globals.window = previous.window;
      globals.IS_REACT_ACT_ENVIRONMENT = previous.act;
    }
  },
}];

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runOverlay, nodeBadgeText } from '../../../../apps/pwa/src/components/workflows/run-overlay.js';
import { overlayLedgerFromFeed, runRecordNotice } from '../../../../apps/pwa/src/components/workflows/run-feed.js';
import { createNexusClient } from '../../../../apps/pwa/src/nexus/client.js';
import { withFakeFetchDevice } from '../../../../apps/pwa/src/test-devices/fake-fetch.js';
import { simWorldFailure } from '../types.js';
import { handleGraphRunFeed } from '../../../nexus/api/graph-run-feed.js';

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-OPS-RUN-ON-CANVAS', title: 'Operations weave budget stop',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'run.json');
    const graphId = ctx.scenarioId;
    writeFileSync(path, JSON.stringify({ id: graphId, ledger: {
      runId: 'recent', graphId, graphVersion: 'v1', status: 'failed', startedAt: null,
      steps: [{ seq: 1, ts: '2026-12-24T00:00:00Z', type: 'node-exit', node: 'build', outcome: 'budget-exceeded' }],
      maps: {}, organRefs: {}, eventsUnreadable: false,
    } }));
    const olderPath = join(ctx.universeRoot, 'older.json');
    writeFileSync(olderPath, JSON.stringify({ id: graphId, ledger: {
      runId: 'older', graphId, graphVersion: 'v1', status: 'blocked', startedAt: null,
      steps: [{ seq: 1, ts: '2026-12-23T00:00:00Z', type: 'node-enter', node: 'review', visit: 1 }],
      maps: {}, organRefs: {}, eventsUnreadable: false,
    } }));
    const recordedPath = join(ctx.universeRoot, 'recorded.json');
    const nodeId = 'inspection';
    const state = { graphId, runId: 'recorded', status: 'failed', nodes: [{ nodeId, ok: false, output: { outcome: 'fail' } }] } as Parameters<typeof graphRunFeedLedger>[0];
    const events = [{ sequence: 1, emittedAt: '2026-12-22T00:00:00Z', type: 'node-leave', source: { nodeId }, data: { nodeId, outcome: 'fail', reason: 'The approval expired' } }] as unknown as Parameters<typeof graphRunFeedLedger>[1];
    writeFileSync(recordedPath, JSON.stringify({ id: graphId, ledger: graphRunFeedLedger(state, events) }));
    const listPath = join(ctx.universeRoot, 'list.json');
    writeFileSync(listPath, JSON.stringify({ id: graphId, runs: [{ runId: 'recent' }, { runId: 'older' }] }));
    const routes = [
      { url: `/v1/graphs/${graphId}/run-feed`, path: listPath },
      { url: `/v1/graphs/${graphId}/run-feed/recent`, path },
      { url: `/v1/graphs/${graphId}/run-feed/older`, path: olderPath },
      { url: `/v1/graphs/${graphId}/run-feed/recorded`, path: recordedPath },
    ].map(route => ({ url: route.url, response: () => new Response(readFileSync(route.path, 'utf8'), { headers: { 'content-type': 'application/json' } }) }));
    const missingUrl = `/v1/graphs/${graphId}/run-feed/missing`;
    const runDir = join(ctx.universeRoot, 'graph-runs', graphId);
    mkdirSync(runDir, { recursive: true });
    rmSync(join(runDir, 'missing.events.jsonl'), { force: true });
    writeFileSync(join(runDir, 'missing.json'), JSON.stringify({ graphId, runId: 'missing', status: 'failed', path: [], nodes: [], executed: 0 }));
    routes.push({ url: missingUrl, response: () => handleGraphRunFeed('GET', missingUrl, { root: ctx.universeRoot })! });
    return withFakeFetchDevice(routes, async () => {
      const client = createNexusClient({ baseUrl: 'http://pwa.test' });
      const list = await client.getGraphRunFeed!(graphId);
      if (list.runs.map(run => run.runId).join(',') !== 'recent,older') return simWorldFailure('recent runs missing', JSON.stringify(list.runs));
      const feed = await client.getGraphRunFeedRun!(graphId, 'recent');
      const overlay = runOverlay(overlayLedgerFromFeed(feed.ledger, {}, null));
      const badge = nodeBadgeText(overlay.nodes.build!);
      ctx.recorder.event('budget-stop', { node: overlay.nodes.build?.state, badge });
      if (overlay.nodes.build?.state !== 'failed') return simWorldFailure('build was not marked failed', `state: ${overlay.nodes.build?.state}`);
      if (badge !== '✗ failed · The run exceeded its budget') return simWorldFailure('budget reason missing', `badge: ${badge}`);
      const older = await client.getGraphRunFeedRun!(graphId, 'older');
      const olderOverlay = runOverlay(overlayLedgerFromFeed(older.ledger, {}, null));
      if (olderOverlay.nodes.review?.state !== 'blocked') return simWorldFailure('older stop missing', JSON.stringify(olderOverlay.nodes));
      const olderBadge = nodeBadgeText(olderOverlay.nodes.review);
      if (olderBadge !== '⛔ blocked · No reason recorded') return simWorldFailure('missing reason not shown', olderBadge);
      const recorded = await client.getGraphRunFeedRun!(graphId, 'recorded');
      const recordedBadge = nodeBadgeText(runOverlay(overlayLedgerFromFeed(recorded.ledger, {}, null)).nodes.inspection!);
      if (recordedBadge !== '✗ failed · The approval expired') return simWorldFailure('recorded reason lost', recordedBadge);
      const missing = await client.getGraphRunFeedRun!(graphId, 'missing');
      const notice = runRecordNotice(missing.ledger);
      if (notice !== 'No event record is available for this run.') return simWorldFailure('missing record not shown', String(notice));
      writeFileSync(join(runDir, 'missing.events.jsonl'), '{broken}\n');
      const broken = await client.getGraphRunFeedRun!(graphId, 'missing');
      const brokenNotice = runRecordNotice(broken.ledger);
      if (brokenNotice !== 'Could not read the event record for this run.') return simWorldFailure('unreadable record not shown', String(brokenNotice));
      return { ok: true };
    });  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...mainScenarios[0]!,
  async run(ctx) {
    const result = await mainScenarios[0]!.run(ctx);
    if (!result.ok) return result;
    return emptyRecordScenarios[0]!.run(ctx);
  },
}];
