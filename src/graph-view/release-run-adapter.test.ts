// GRAPH-VIEW-ADAPTER-RELEASE-RUN (0.4.12 · P1):
// Verifies projection of release-loop live observations and persisted GraphRunState ledgers
// into canonical graph.view events (cut -> gate -> rehearsal -> publish -> rail).

import { describe, expect, test } from 'bun:test';
import type { GraphProgressObservation } from '../graph-runner/graph-progress-observation.js';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import { projectGraphLoopViews } from './model.js';
import { renderGraphViewInline } from './render.js';
import {
  RELEASE_RUN_STAGE_SPECS,
  createReleaseRunGraphViewAdapter,
  projectReleaseRunGraph,
} from './release-run-adapter.js';

const T0 = Date.parse('2026-12-01T00:00:00.000Z');
let seq = 0;
function obs(
  nodeId: string,
  kind: GraphProgressObservation['kind'],
  sec: number,
  opts: { graphId?: string; runId?: string; attempt?: number } = {},
): GraphProgressObservation {
  seq += 1;
  return {
    version: 1,
    eventId: `rel-ev-${seq}`,
    sequence: seq,
    graphId: opts.graphId ?? 'release-loop',
    runId: opts.runId ?? 'rel-0412',
    nodeId,
    attempt: opts.attempt ?? 1,
    at: new Date(T0 + sec * 1000).toISOString(),
    dryRun: false,
    kind,
  };
}

describe('GRAPH-VIEW-ADAPTER-RELEASE-RUN — live stream projection', () => {
  test('pre-queues cut->gate->rehearsal->publish->rail, tracks gate shard retries, decisions, and publish signature checkpoint', () => {
    const adapter = createReleaseRunGraphViewAdapter({ title: '0.4.12' });
    expect(adapter.observe(obs('docparse', 'started', 0, { graphId: 'absorb-ingest' }))).toEqual([]);

    adapter.observe(obs('cut-branch', 'started', 0));
    adapter.observe(obs('pre-gate-join', 'completed', 5));

    // Gate stage with parallel shards, shard-2 failure + retry, and residual-run rework
    adapter.observe(obs('gate:shard-1', 'started', 6));
    adapter.observe(obs('gate:shard-2', 'started', 6));
    adapter.observe(obs('gate:shard-1', 'completed', 20));
    adapter.observe(obs('gate:shard-2', 'failed', 21));
    adapter.observe(obs('gate-triage', 'completed', 22));
    adapter.observe(obs('residual-run', 'started', 23));
    adapter.observe(obs('residual-run', 'completed', 28));
    adapter.observe(obs('gate:shard-2', 'retrying', 29, { attempt: 2 }));
    adapter.observe(obs('gate:shard-2', 'completed', 35, { attempt: 2 }));
    adapter.observe(obs('traffic-gate-passed', 'completed', 36));

    // Rehearsal stage
    adapter.observe(obs('mac-smoke', 'started', 37));
    adapter.observe(obs('pwa', 'completed', 40));
    adapter.observe(obs('notes-check', 'completed', 45));

    // Publish HITL checkpoint
    adapter.observe(obs('approve-publish', 'started', 46));
    const waitingViews = projectGraphLoopViews(adapter.events);
    const waiting = waitingViews.get('release-loop:rel-0412')!;
    expect(waiting.kind).toBe('release');
    expect(waiting.lead).toBe('REL');
    expect(waiting.title).toBe('0.4.12');
    expect(waiting.stages.map((s) => [s.id, s.status])).toEqual([
      ['cut', 'done'],
      ['gate', 'done'],
      ['rehearsal', 'done'],
      ['publish', 'running'],
      ['rail', 'queued'],
    ]);
    expect(waiting.workers.find((w) => w.id === 'gate:shard-2')?.retries).toBe(1);
    expect(waiting.decisions.some((d) => d.question === 'gate-triage')).toBe(true);
    expect(waiting.checkpoints).toEqual([
      { id: 'publish', status: 'waiting', actor: 'JUD', summary: 'publish signature' },
    ]);
    expect(waitingViews.get('release-loop:rel-0412:gate:r1')).toMatchObject({
      parentLoopId: 'release-loop:rel-0412',
      parentNode: 'gate',
      round: 1,
      status: 'done',
    });

    // Finish publish + rail
    adapter.observe(obs('approve-publish', 'completed', 50));
    adapter.observe(obs('release-post-publish-join', 'completed', 55));
    adapter.observe(obs('verify', 'started', 56));
    adapter.observe(obs('ops-upgrade', 'completed', 65));
    adapter.settle(T0 + 66_000);

    const done = projectGraphLoopViews(adapter.events).get('release-loop:rel-0412')!;
    expect(done.status).toBe('done');
    expect(done.stages.map((s) => s.status)).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(done.checkpoints[0]?.status).toBe('passed');
    const inline = renderGraphViewInline(done, 100, { nowMs: T0 + 67_000 });
    expect(inline.length).toBe(1);
    expect(inline[0]).toContain('✓ release · 0.4.12');
    expect(inline[0]).toContain('5/5 stages');
  });
});

describe('GRAPH-VIEW-ADAPTER-RELEASE-RUN — persisted GraphRunState ledger projection', () => {
  test('projects awaiting-approval release ledger with pending JUD publish signature', () => {
    const state: GraphRunState = {
      graphId: 'release-loop',
      runId: 'rel-ledger-1',
      status: 'awaiting-approval',
      startedAt: new Date(T0).toISOString(),
      input: { version: '0.4.12' },
      path: ['cut-branch', 'pre-gate-join', 'gate:shard-1', 'traffic-gate-passed', 'notes-check', 'approve-publish'],
      nodes: [
        { nodeId: 'cut-branch', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 1000).toISOString(), endedAt: new Date(T0 + 3000).toISOString() },
        { nodeId: 'pre-gate-join', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 3000).toISOString(), endedAt: new Date(T0 + 4000).toISOString() },
        { nodeId: 'gate:shard-1', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 4000).toISOString(), endedAt: new Date(T0 + 10_000).toISOString() },
        { nodeId: 'traffic-gate-passed', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 10_000).toISOString(), endedAt: new Date(T0 + 11_000).toISOString() },
        { nodeId: 'notes-check', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 11_000).toISOString(), endedAt: new Date(T0 + 15_000).toISOString() },
      ],
      edgeChoices: [
        { from: 'gate-triage', visit: 1, to: 'traffic-gate-passed', via: 'when', checked: [] },
      ],
      pending: {
        nodeId: 'approve-publish',
        message: 'JUD publish signature required',
        since: new Date(T0 + 16_000).toISOString(),
      },
      executed: 5,
      dryRun: false,
      statePath: '/tmp/rel-ledger-1.json',
    };

    const view = projectGraphLoopViews(projectReleaseRunGraph(state)).get('release-loop:rel-ledger-1')!;
    expect(view.title).toBe('0.4.12');
    expect(view.status).toBe('running');
    expect(view.stages.map((s) => [s.id, s.status])).toEqual([
      ['cut', 'done'],
      ['gate', 'done'],
      ['rehearsal', 'done'],
      ['publish', 'queued'],
      ['rail', 'queued'],
    ]);
    expect(view.checkpoints).toEqual([
      { id: 'publish', status: 'waiting', actor: 'JUD', summary: 'JUD publish signature required' },
    ]);
    expect(view.decisions[0]).toMatchObject({ question: 'gate-triage route', choice: 'traffic-gate-passed', route: 'code' });
    expect(RELEASE_RUN_STAGE_SPECS.length).toBe(5);
  });

  test('projects failed release ledger cleanly', () => {
    const state: GraphRunState = {
      graphId: 'release-loop',
      runId: 'rel-ledger-fail',
      status: 'failed',
      startedAt: new Date(T0).toISOString(),
      finishedAt: new Date(T0 + 12_000).toISOString(),
      boardEdition: { version: '0.4.12' },
      path: ['cut-branch', 'gate:shard-2'],
      nodes: [
        { nodeId: 'cut-branch', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 1000).toISOString(), endedAt: new Date(T0 + 2000).toISOString() },
        { nodeId: 'gate:shard-2', ok: false, exit: 1, executed: true, startedAt: new Date(T0 + 2000).toISOString(), endedAt: new Date(T0 + 12_000).toISOString() },
      ],
      executed: 2,
      dryRun: false,
      statePath: '/tmp/rel-ledger-fail.json',
    };

    const view = projectGraphLoopViews(projectReleaseRunGraph(state)).get('release-loop:rel-ledger-fail')!;
    expect(view.status).toBe('failed');
    expect(view.stages.find((s) => s.id === 'gate')?.status).toBe('failed');
    expect(view.workers.find((w) => w.id === 'gate:shard-2')?.status).toBe('failed');
  });
});
