import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOverlay, type RunOverlayLedger } from '../../../../apps/pwa/src/components/workflows/run-overlay.js';
import { createNexusClient } from '../../../../apps/pwa/src/nexus/client.js';
import { overlayLedgerFromFeed } from '../../../../apps/pwa/src/components/workflows/run-feed.js';
import { withFakeFetchDevice } from '../../../../apps/pwa/src/test-devices/fake-fetch.js';
import type { SimWorldScenario } from '../types.js';

const seeds: readonly RunOverlayLedger[] = [
  { runId: 'one', graphVersion: 'v1', steps: [
    { seq: 1, ts: 't1', type: 'node-enter', node: 'a', visit: 1 },
    { seq: 2, ts: 't2', type: 'node-exit', node: 'a', outcome: 'pass' },
    { seq: 3, ts: 't3', type: 'edge-taken', from: 'a', to: 'b', via: 'outcome' },
    { seq: 4, ts: 't4', type: 'node-enter', node: 'b', visit: 1 },
  ] },
  { runId: 'two', graphVersion: 'v1', steps: [
    { seq: 1, ts: 't1', type: 'node-enter', node: 'retry', visit: 1 },
    { seq: 2, ts: 't2', type: 'node-exit', node: 'retry', outcome: 'rework' },
    { seq: 3, ts: 't3', type: 'node-enter', node: 'retry', visit: 2 },
    { seq: 4, ts: 't4', type: 'node-exit', node: 'retry', outcome: 'rework' },
    { seq: 5, ts: 't5', type: 'node-exit', node: 'human', outcome: 'needs-human' },
    { seq: 6, ts: 't6', type: 'node-exit', node: 'failure', outcome: 'failed' },
  ] },
  { runId: 'three', graphVersion: 'v1', maps: { map: { done: 2, total: 5 } }, steps: [
    { seq: 1, ts: 't1', type: 'node-enter', node: 'map', visit: 1 },
    { seq: 2, ts: 't2', type: 'node-exit', node: 'map', outcome: 'pass' },
  ] },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-RUN-OVERLAY-3', title: 'Prove exported run overlay with synthetic events',
  async run(ctx) {
    const graphId = ctx.scenarioId;
    const unmatchedSeed: RunOverlayLedger = { runId: 'baseline', graphVersion: 'v1', steps: [
      { seq: 1, ts: 't', type: 'node-enter', node: 'a', visit: 1 },
      { seq: 2, ts: 't', type: 'priority-changed', node: 'z', from: 1, to: 2, decider: 'test', reason: 'test' },
    ] };
    const ledgers = [...seeds, unmatchedSeed];
    const routes = ledgers.map((ledger) => {
      const path = join(ctx.universeRoot, `${ledger.runId}.json`);
      writeFileSync(path, JSON.stringify({ id: graphId, ledger: {
        ...ledger, graphId, status: 'running', startedAt: null, maps: ledger.maps ?? {}, organRefs: {}, eventsUnreadable: false,
      } }));
      return { url: `/v1/graphs/${graphId}/run-feed/${ledger.runId}`, response: () => new Response(readFileSync(path, 'utf8'), {
        headers: { 'content-type': 'application/json' },
      }) };
    });
    return withFakeFetchDevice(routes, async (device) => {
      const client = createNexusClient({ baseUrl: 'http://pwa.test' });
      const load = async (id: string) => {
        const feed = await client.getGraphRunFeedRun!(graphId, id);
        return overlayLedgerFromFeed(feed.ledger, {}, null);
      };
      const [one, two, three, other] = await Promise.all(['one', 'two', 'three', 'baseline'].map(load));
      const a = runOverlay(one!), b = runOverlay(two!), c = runOverlay(three!), replay = runOverlay(three!, { uptoSeq: 1 });
      const unmatched = runOverlay(other!);
      const actual = {
        runningDone: [a.nodes.a?.state, a.nodes.b?.state, a.edges],
        rework: [b.nodes.retry?.state, b.nodes.retry?.retries, b.nodes.human?.state, b.nodes.failure?.state],
        mapReplay: [c.nodes.map?.state, c.nodes.map?.map, replay.nodes.map?.state, replay.nodes.map?.map],
        unmatched, requests: device.calls().map((call) => [call.method, call.status]),
      };
      const expected = {
        runningDone: ['done', 'running', [{ from: 'a', to: 'b', exit: 'pass', seq: 3 }]],
        rework: ['rework', 1, 'needs-human', 'failed'],
        mapReplay: ['done', { done: 2, total: 5 }, 'running', null],
        unmatched: { runId: 'baseline', graphVersion: 'v1', newerDraft: false, upto: 2, lastSeq: 2, finished: false,
          nodes: { a: { node: 'a', state: 'running', visits: 1, retries: 0, revisits: 0, outcome: null, enteredAt: 't',
            map: null, appended: null, organ: null, skippedReason: null, seq: 1 } }, edges: [], appended: [], rerouted: [] },
        requests: [['GET', 200], ['GET', 200], ['GET', 200], ['GET', 200]],
      };
      ctx.recorder.event('pwa.canvas-run-overlay-3', actual);
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'overlay mismatch', diff: JSON.stringify(actual) };
    });
  },
}];
