import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphEvent } from '../../../graph-runner/graph-events.js';
import {
  dispatchGraphExternalSubscriptions,
  registerGraphSseListener,
  saveGraphExternalSubscription,
} from '../../../graph-runner/graph-run-msg-subscriptions.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGraphNodeSubscribeExternalSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = mkdtempSync(join(tmpdir(), `sim-ext-sub-s${seed}-`));
  const gId = `graph-ext-s${seed}`;
  const targetNode = `node-watch-s${seed}`;
  const otherNode = `node-other-s${seed}`;
  const runKey = `run-s${seed}`;
  const sseTarget = `sse-client-s${seed}`;
  const hookUrl = `https://hooks.example.test/s${seed}`;

  const receivedHooks: string[] = [];
  const receivedSse: string[] = [];
  const off = registerGraphSseListener(sseTarget, (ev) => {
    receivedSse.push(ev.eventId);
  });

  try {
    saveGraphExternalSubscription(root, {
      id: `sub-hook-s${seed}`,
      graphId: gId,
      channel: 'webhook',
      target: hookUrl,
      type: 'node-end',
      match: { nodeId: targetNode, outcome: 'done' },
    });
    saveGraphExternalSubscription(root, {
      id: `sub-sse-s${seed}`,
      graphId: gId,
      channel: 'sse',
      target: sseTarget,
      type: 'node-end',
      match: { nodeId: targetNode },
    });

    const mockFetch = (async (input: string | URL | Request) => {
      receivedHooks.push(String(input));
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const ignoredEvent: GraphEvent = {
      eventId: `ev-ignore-s${seed}`,
      graphId: gId,
      runId: runKey,
      sequence: 1,
      type: 'node-end',
      emittedAt: new Date().toISOString(),
      source: { kind: 'node', nodeId: otherNode },
      data: { outcome: 'done' },
    };
    await dispatchGraphExternalSubscriptions(root, ignoredEvent, { fetchFn: mockFetch });
    if (receivedHooks.length !== 0 || receivedSse.length !== 0) {
      return { ok: false, reason: 'filter-leaked-other-node', diff: JSON.stringify({ receivedHooks, receivedSse }) };
    }

    const matchedEvent: GraphEvent = {
      eventId: `ev-match-s${seed}`,
      graphId: gId,
      runId: runKey,
      sequence: 2,
      type: 'node-end',
      emittedAt: new Date().toISOString(),
      source: { kind: 'node', nodeId: targetNode },
      data: { outcome: 'done' },
    };
    const dispatched = await dispatchGraphExternalSubscriptions(root, matchedEvent, { fetchFn: mockFetch });
    const hookCount: number = receivedHooks.length;
    const sseCount: number = receivedSse.length;
    if (hookCount !== 1 || sseCount !== 1 || !dispatched.every((d) => d.ok)) {
      return {
        ok: false,
        reason: 'external-dispatch-mismatch',
        diff: JSON.stringify({ receivedHooks, receivedSse, dispatched }),
      };
    }

    ctx.recorder.event('sup:graph-node-subscribe-external', {
      seed,
      deliveredCount: dispatched.length,
    });
    return { ok: true };
  } finally {
    off();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-NODE-SUBSCRIBE-EXTERNAL',
    title: 'GRAPH-NODE-SUBSCRIBE-EXTERNAL: graph-wide webhook and SSE node-change subscriptions with filtering',
    run: runGraphNodeSubscribeExternalSim,
  },
];
