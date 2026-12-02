// GRAPH-VIEW-ADAPTER-APP-BUILD (0.4.12 · P1):
// Verifies live GraphProgressObservation projection, persisted GraphRunState projection,
// nested reflection/repair rounds, HITL deploy:approval checkpoints, and automatic wiring
// through createRunnerProgressProjector.

import { describe, expect, test } from 'bun:test';
import type { GraphProgressObservation } from '../graph-runner/graph-progress-observation.js';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import {
  APP_BUILD_STAGE_SPECS,
  createAppBuildGraphViewAdapter,
  projectAppBuildGraphRun,
} from './app-build-adapter.js';
import { projectGraphLoopViews } from './model.js';
import { renderGraphViewInline } from './render.js';
import { createRunnerProgressProjector } from './runner-progress.js';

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
    eventId: `ev-${seq}`,
    sequence: seq,
    graphId: opts.graphId ?? 'app-build',
    runId: opts.runId ?? 'run-ab-001',
    nodeId,
    attempt: opts.attempt ?? 1,
    at: new Date(T0 + sec * 1000).toISOString(),
    dryRun: false,
    kind,
  };
}

describe('GRAPH-VIEW-ADAPTER-APP-BUILD — live stream & runner-progress wiring', () => {
  test('projects all 5 stages up front, tracks nested reflection/repair rounds, parallel lanes, and deploy approval', () => {
    const projector = createRunnerProgressProjector();
    projector.observe(obs('source-reserve', 'started', 0));
    projector.observe(obs('source-read:doc-1', 'started', 2));
    projector.observe(obs('source-read:doc-1', 'completed', 4));
    projector.observe(obs('source-read', 'completed', 5));

    const afterIntent = projectGraphLoopViews(projector.events).get('app-build:run-ab-001')!;
    expect(afterIntent.kind).toBe('app_build');
    expect(afterIntent.stages.map((s) => [s.id, s.status])).toEqual([
      ['intent', 'done'],
      ['arch', 'queued'],
      ['code', 'queued'],
      ['verify', 'queued'],
      ['deploy', 'queued'],
    ]);

    // Reflection sub-loop + decision inside arch
    projector.observe(obs('architecture', 'started', 6));
    projector.observe(obs('architecture-reflection', 'started', 8));
    projector.observe(obs('architecture-reflection', 'completed', 10));
    projector.observe(obs('file-plan', 'completed', 12));

    // Code stage with failure + retry + repair
    projector.observe(obs('files', 'started', 13));
    projector.observe(obs('files', 'failed', 15));
    projector.observe(obs('classify-files', 'completed', 16));
    projector.observe(obs('repair-generation', 'started', 17));
    projector.observe(obs('repair-generation', 'completed', 19));
    projector.observe(obs('files', 'retrying', 20, { attempt: 2 }));
    projector.observe(obs('files', 'completed', 23, { attempt: 2 }));

    // Verify & deploy with HITL approval checkpoint
    projector.observe(obs('verify-repair', 'started', 24));
    projector.observe(obs('materialize', 'completed', 27));
    projector.observe(obs('review-publish', 'started', 28));

    const waitingViews = projectGraphLoopViews(projector.events);
    const waiting = waitingViews.get('app-build:run-ab-001')!;
    expect(waiting.checkpoints).toEqual([
      { id: 'deploy:approval', status: 'waiting', actor: 'owner', summary: 'publish review' },
    ]);
    expect(waiting.decisions.some((d) => d.question === 'architecture-reflection')).toBe(true);
    expect(waiting.decisions.some((d) => d.question === 'classify-files')).toBe(true);
    expect(waitingViews.get('app-build:run-ab-001:arch:r1')).toMatchObject({
      parentLoopId: 'app-build:run-ab-001',
      parentNode: 'arch',
      round: 1,
      status: 'done',
    });
    expect(waitingViews.get('app-build:run-ab-001:code:r1')).toMatchObject({
      parentLoopId: 'app-build:run-ab-001',
      parentNode: 'code',
      round: 1,
      status: 'done',
    });

    projector.observe(obs('review-publish', 'completed', 30));
    projector.observe(obs('publish', 'completed', 35));
    projector.settle(T0 + 36_000);

    const done = projectGraphLoopViews(projector.events).get('app-build:run-ab-001')!;
    expect(done.status).toBe('done');
    expect(done.stages.map((s) => s.status)).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(done.checkpoints[0]?.status).toBe('passed');
    const inline = renderGraphViewInline(done, 100, { nowMs: T0 + 37_000 });
    expect(inline.length).toBe(1);
    expect(inline[0]).toContain('✓ app_build');
    expect(inline[0]).toContain('5/5 stages');
  });

  test('non-app-build graphs keep the generic runner-progress stage list unchanged', () => {
    const projector = createRunnerProgressProjector();
    projector.observe(obs('step-a', 'started', 0, { graphId: 'other-graph', runId: 'run-2' }));
    const view = projectGraphLoopViews(projector.events).get('other-graph:run-2')!;
    expect(view.stages.map((s) => s.id)).toEqual(['step-a']);
  });

  test('direct adapter ignores non-app-build observations and settles failed runs as failed', () => {
    const adapter = createAppBuildGraphViewAdapter({ title: 'concert-app' });
    expect(adapter.observe(obs('docparse', 'started', 0, { graphId: 'absorb-ingest' }))).toEqual([]);
    adapter.observe(obs('source-reserve', 'started', 1));
    adapter.observe(obs('source-reserve', 'failed', 3));
    adapter.settle(T0 + 4000);
    const view = projectGraphLoopViews(adapter.events).get('app-build:run-ab-001')!;
    expect(view.title).toBe('concert-app');
    expect(view.status).toBe('failed');
    expect(view.stages.find((s) => s.id === 'intent')?.status).toBe('failed');
  });
});

describe('GRAPH-VIEW-ADAPTER-APP-BUILD — persisted GraphRunState ledger projection', () => {
  test('projects a running app-build ledger with pending HITL review-publish checkpoint', () => {
    const state: GraphRunState = {
      graphId: 'app-build',
      runId: 'run-ledger-1',
      status: 'awaiting-approval',
      startedAt: new Date(T0).toISOString(),
      input: { appSlug: 'concert-tickets' },
      path: ['source-reserve', 'source-read', 'architecture', 'file-plan', 'files', 'materialize', 'review-publish'],
      nodes: [
        { nodeId: 'source-reserve', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 1000).toISOString(), endedAt: new Date(T0 + 2000).toISOString() },
        { nodeId: 'source-read', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 2000).toISOString(), endedAt: new Date(T0 + 5000).toISOString() },
        { nodeId: 'architecture', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 5000).toISOString(), endedAt: new Date(T0 + 8000).toISOString() },
        { nodeId: 'architecture-reflection', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 8000).toISOString(), endedAt: new Date(T0 + 9000).toISOString() },
        { nodeId: 'file-plan', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 9000).toISOString(), endedAt: new Date(T0 + 10_000).toISOString() },
        { nodeId: 'files', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 10_000).toISOString(), endedAt: new Date(T0 + 15_000).toISOString() },
        { nodeId: 'materialize', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 15_000).toISOString(), endedAt: new Date(T0 + 18_000).toISOString() },
      ],
      edgeChoices: [
        { from: 'architecture-reflection', visit: 1, to: 'file-plan', via: 'edge', checked: [] },
      ],
      pending: {
        nodeId: 'review-publish',
        message: '생성된 앱의 격리 시험을 확인했습니다. 게시 승인을 진행합니까?',
        since: new Date(T0 + 19_000).toISOString(),
      },
      executed: 7,
      dryRun: false,
      statePath: '/tmp/run-ledger-1.json',
    };

    const events = projectAppBuildGraphRun(state);
    const views = projectGraphLoopViews(events);
    const main = views.get('app-build:run-ledger-1')!;
    expect(main.title).toBe('concert-tickets');
    expect(main.status).toBe('running');
    expect(main.stages.map((s) => [s.id, s.status])).toEqual([
      ['intent', 'done'],
      ['arch', 'done'],
      ['code', 'done'],
      ['verify', 'done'],
      ['deploy', 'queued'],
    ]);
    expect(main.checkpoints).toEqual([
      {
        id: 'deploy:approval',
        status: 'waiting',
        actor: 'owner',
        summary: '생성된 앱의 격리 시험을 확인했습니다. 게시 승인을 진행합니까?',
      },
    ]);
    expect(main.decisions.length).toBe(1);
    expect(main.decisions[0]).toMatchObject({ question: 'architecture-reflection route', choice: 'file-plan' });
    expect(APP_BUILD_STAGE_SPECS.length).toBe(5);
  });

  test('projects a completed app-build ledger into a folded done loop', () => {
    const state: GraphRunState = {
      graphId: 'app-build',
      runId: 'run-ledger-done',
      status: 'done',
      startedAt: new Date(T0).toISOString(),
      finishedAt: new Date(T0 + 25_000).toISOString(),
      input: { appSlug: 'menu-board' },
      path: ['source-read', 'file-plan', 'files', 'materialize', 'review-publish', 'publish'],
      nodes: [
        { nodeId: 'source-read', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 1000).toISOString(), endedAt: new Date(T0 + 4000).toISOString() },
        { nodeId: 'file-plan', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 4000).toISOString(), endedAt: new Date(T0 + 8000).toISOString() },
        { nodeId: 'files', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 8000).toISOString(), endedAt: new Date(T0 + 14_000).toISOString() },
        { nodeId: 'materialize', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 14_000).toISOString(), endedAt: new Date(T0 + 18_000).toISOString() },
        { nodeId: 'review-publish', ok: true, exit: 0, executed: true, decidedBy: 'owner', startedAt: new Date(T0 + 18_000).toISOString(), endedAt: new Date(T0 + 20_000).toISOString() },
        { nodeId: 'publish', ok: true, exit: 0, executed: true, startedAt: new Date(T0 + 20_000).toISOString(), endedAt: new Date(T0 + 25_000).toISOString() },
      ],
      executed: 6,
      dryRun: false,
      statePath: '/tmp/run-ledger-done.json',
    };

    const view = projectGraphLoopViews(projectAppBuildGraphRun(state)).get('app-build:run-ledger-done')!;
    expect(view.status).toBe('done');
    expect(view.stages.every((s) => s.status === 'done')).toBe(true);
    expect(view.checkpoints).toEqual([
      { id: 'deploy:approval', status: 'passed', actor: 'owner', summary: 'publish review' },
    ]);
  });
});
