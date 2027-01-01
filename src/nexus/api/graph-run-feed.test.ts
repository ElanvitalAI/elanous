// CANVAS-RUN-OVERLAY feed — proof in a test-universe daemon (routeRequest in-process · state root = a temp config dir):
//   the real graph runner runs a weave with a rework loop (seeded outcomes) → GET /v1/graphs/<id>/run-feed lists it →
//   GET …/run-feed/<runId> gives the ledger projection → the PWA's own assembler (run-feed.ts) ⊕ overlay (run-overlay.ts)
//   draw badges that match what the runner actually did (visits · retries · last state) — seeds × runs.
//   ⊕ operator gate (no token → refused) · organ refs + map evidence from the run state → organ badge folded by foldStage.
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { resetUserConfig } from '../../user-config.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { runGraph, type GraphRunState } from '../../graph-runner/runner.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { NexusEventBus } from './event-bus.js';
import { routeRequest } from './http-server.js';
import { graphRunFeedLedger, type GraphRunFeedLedger, type GraphRunFeedSummary } from './graph-run-feed.js';
import { elanStagePolicy } from '../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../work-canvas/work-policy.js';
import { overlayLedgerFromFeed } from '../../../apps/pwa/src/components/workflows/run-feed.js';
import { runOverlay } from '../../../apps/pwa/src/components/workflows/run-overlay.js';

test('run feed exposes the quality@1 result carried by the real unit call', () => {
  const state = {
    graphId: 'build', runId: 'run-1', status: 'done', nodes: [{ nodeId: 'check', ok: true, executed: true,
      output: JSON.stringify({ outcome: 'repair', result: { verdict: 'repair', steps: {
        findings: { status: 'bad', why: 'Two findings', n: 2 }, tested: { status: 'good', why: 'Tests passed' },
        breaks: { status: 'unmeasured', why: 'No baseline' }, unsteady: { status: 'good', why: 'Stable' },
      }, unmeasured: ['breaks'], why: 'Findings need repair' }, evidence: {} }) }],
    unitCalls: [{ node: 'check', unit: 'quality', version: 1, childRunId: 'child', exit: 'repair', steps: 7 }],
  } as unknown as GraphRunState;
  expect((graphRunFeedLedger(state, []) as any).quality).toEqual([{ node: 'check', result: {
    verdict: 'repair', steps: { findings: { status: 'bad', why: 'Two findings', n: 2 }, tested: { status: 'good', why: 'Tests passed' },
      breaks: { status: 'unmeasured', why: 'No baseline' }, unsteady: { status: 'good', why: 'Stable' } },
    unmeasured: ['breaks'], why: 'Findings need repair',
  } }]);
});

const OWNER = 'owner-token-run-feed';
const dirs: string[] = [];
const startCwd = process.cwd();
afterEach(() => {
  process.chdir(startCwd);
  resetUserConfig();
  resetElanousConfigDir();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function daemon() {
  const dir = mkdtempSync(join(tmpdir(), 'run-feed-api-'));
  dirs.push(dir);
  setElanousConfigDir(dir);
  resetUserConfig();
  // Operator mode on, as on the HQ daemon (the same fixture as graphs-v2-api.test.ts) — the door is operator-only.
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ operator: { enabled: true, proxySecretFile: join(dir, 'secret') } }));
  writeFileSync(join(dir, 'secret'), 'run-feed-proxy-secret-0123456789', { mode: 0o600 });
  chmodSync(join(dir, 'secret'), 0o600);
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken: OWNER, noAuth: false } };
  const send = async (path: string, token: string | null = OWNER): Promise<Response> => {
    const headers: Record<string, string> = { 'sec-fetch-site': 'cross-site' };
    if (token) headers.authorization = `Bearer ${token}`;
    return (await routeRequest(new Request(`http://ops.test${path}`, { method: 'GET', headers }), opts, {} as never, null, createDevProxyRuntimeRef()))!;
  };
  const get = async <T>(path: string): Promise<T> => {
    const res = await send(path);
    const json = await res.json() as T;
    if (!res.ok) throw new Error(`nexus ${res.status} on ${path}: ${JSON.stringify(json)}`);
    return json;
  };
  return { dir, send, get };
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** plan → build → review (seeded: rework back to build · ok → done · fail → failed). */
function weave(dir: string, id: string): string {
  const file = join(dir, `${id}.yaml`);
  writeFileSync(file, [
    `graph_id: ${id}`, 'version: 1', 'entry_node: plan', 'terminal_nodes: [done, failed]', 'nodes:',
    '  - { node_id: plan, kind: agent, recipe: handler:plan, max_visits: 1 }',
    '  - { node_id: build, kind: agent, recipe: handler:build, max_visits: 5 }',
    '  - { node_id: review, kind: judge, recipe: handler:review, max_visits: 5 }',
    '  - { node_id: done, kind: gate, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, max_visits: 1 }',
    'edges:',
    '  - { from: plan, on: outcome, map: { ok: build, fail: failed } }',
    '  - { from: build, on: outcome, map: { ok: review, fail: failed } }',
    '  - { from: review, on: outcome, map: { ok: done, rework: build, fail: failed } }',
    '',
  ].join('\n'));
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  return file;
}

export const SIM_SEEDS = 12;
describe(`in-process daemon · ${SIM_SEEDS} seeds × 2 runs — real runner → run-feed → overlay`, () => {
  test('badges match what the runner did · list is newest first · operator gate', async () => {
    const d = daemon();
    const root = effectiveInstanceRoot();
    let pass = 0; let runsTotal = 0; let reworks = 0; let failed = 0;
    for (let seed = 1; seed <= SIM_SEEDS; seed++) {
      const id = `feed-${seed}`;
      const file = weave(d.dir, id);
      const truth: Array<{ runId: string; reviews: string[] }> = [];
      for (let run = 0; run < 2; run++) {
        const r = rng(seed * 10 + run);
        const reviews: string[] = [];
        const handlers = {
          plan: async () => ({ ok: true, outcome: 'ok' }),
          build: async () => ({ ok: true, outcome: 'ok' }),
          review: async () => {
            const roll = reviews.length >= 3 ? 0.9 : r();
            const outcome = roll < 0.45 ? 'rework' : roll < 0.55 ? 'fail' : 'ok';
            reviews.push(outcome);
            return { ok: outcome !== 'fail', outcome };
          },
        };
        const runId = `r${run}-${seed}`;
        const st = await runGraph(file, { runId, deps: { root, inProcessHandlers: handlers } });
        expect(['done', 'failed']).toContain(st.status);
        truth.push({ runId, reviews });
      }
      const list = await d.get<{ runs: GraphRunFeedSummary[] }>(`/v1/graphs/${id}/run-feed`);
      expect(list.runs.map((x) => x.runId).sort()).toEqual(truth.map((t) => t.runId).sort());
      for (const t of truth) {
        runsTotal++;
        const { ledger } = await d.get<{ ledger: GraphRunFeedLedger }>(`/v1/graphs/${id}/run-feed/${t.runId}`);
        const o = runOverlay(overlayLedgerFromFeed(ledger as never, {}, null));
        const rw = t.reviews.filter((x) => x === 'rework').length;
        reworks += rw;
        const last = t.reviews.at(-1);
        if (last === 'fail') failed++;
        const ok = o.nodes.review?.visits === t.reviews.length
          && o.nodes.review?.retries === rw && o.nodes.build?.revisits === rw && o.nodes.build?.retries === 0 && o.nodes.build?.visits === rw + 1
          && o.nodes.review?.state === (last === 'fail' ? 'failed' : 'done')
          && (last === 'fail' ? o.nodes.failed?.visits === 1 : o.nodes.done?.visits === 1)
          && o.edges.some((e) => e.from === 'review' && e.to === (last === 'fail' ? 'failed' : 'done'))
          && (rw === 0 || o.edges.some((e) => e.from === 'review' && e.to === 'build' && e.exit === 'rework'))
          && ledger.eventsUnreadable === false;
        expect({ seed, run: t.runId, ok, reviews: t.reviews }).toEqual({ seed, run: t.runId, ok: true, reviews: t.reviews });
        if (ok) pass++;
      }
    }
    expect(pass).toBe(runsTotal);
    expect(reworks).toBeGreaterThan(0);
    expect(failed).toBeGreaterThan(0);
    console.log(`run-feed sim: seeds ${SIM_SEEDS} · runs ${runsTotal} · pass ${pass} · reworks ${reworks} · failed ${failed}`);

    // The same existing run: missing record, malformed record, then an empty but readable record.
    const eventPath = join(root, 'graph-runs', 'feed-1', 'r0-1.events.jsonl');
    rmSync(eventPath);
    const missing = await d.get<{ ledger: GraphRunFeedLedger }>('/v1/graphs/feed-1/run-feed/r0-1');
    expect(missing.ledger.eventsMissing).toBe(true);
    expect(missing.ledger.eventsUnreadable).toBe(false);
    writeFileSync(eventPath, '{broken}\n');
    const broken = await d.get<{ ledger: GraphRunFeedLedger }>('/v1/graphs/feed-1/run-feed/r0-1');
    expect(broken.ledger.eventsMissing).toBe(false);
    expect(broken.ledger.eventsUnreadable).toBe(true);
    writeFileSync(eventPath, '');
    const empty = await d.get<{ ledger: GraphRunFeedLedger }>('/v1/graphs/feed-1/run-feed/r0-1');
    expect(empty.ledger.eventsMissing).toBe(false);
    expect(empty.ledger.eventsUnreadable).toBe(false);

    // operator gate: no token → refused · unknown run → 404 · a run of another graph is not served under this id
    const refused = await d.send('/v1/graphs/feed-1/run-feed', null);
    expect([401, 403]).toContain(refused.status);
    expect((await d.send('/v1/graphs/feed-1/run-feed/nope')).status).toBe(404);
    writeFileSync(join(root, 'graph-runs', 'feed-1', 'corrupt.json'), '{broken');
    expect((await d.send('/v1/graphs/feed-1/run-feed/corrupt')).status).toBe(500);
    expect((await d.send('/v1/graphs/feed-2/run-feed/r0-1')).status).toBe(404);
  }, 120_000); // 출처: 내부 문서 `WORKFLOW-CANVAS` §9 — 24 real runner runs in-process on a loaded host
});

describe('state facts → organ refs · map evidence · ARG rewires (pure)', () => {
  const STAGE_LINES = readFileSync(join(import.meta.dir, '../../../test/fixtures/organ-events/kd-real4.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  const gen = STAGE_LINES[0]!.gen as number;
  const organ = STAGE_LINES[0]!.organ as string;
  const state = {
    graphId: 'g', runId: 'r', status: 'done', path: ['a', 'm', 'o'], startedAt: '2026-12-11T15:00:00.000Z',
    graphExtensionLedger: { graphHash: 'h1', ext: {} },
    nodes: [
      { nodeId: 'a', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', evidence: { road: { road: 'browser', reason: 'The page is open.' } } }) },
      { nodeId: 'm', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'done', evidence: { totalItems: 40, doneCount: 12 } }) },
      { nodeId: 'o', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'done', evidence: { organ, generation: gen } }) },
    ],
    unitCalls: [{ node: 'o2', unit: 'organ-unit', version: 1, hash: 'x', childRunId: `organ:${organ}#g${gen}`, exit: 'done', steps: 1 }],
    adaptiveRewiredEdges: [{ from: 'a', on: 'ok', previousTo: 'm', to: 'o', rationale: 'skip the map', eventId: 'g:r:3', subscriberId: 'captain' }],
  } as unknown as GraphRunState;
  const ev = (sequence: number, type: string, nodeId: string, data: Record<string, unknown> = {}) =>
    ({ graphId: 'g', runId: 'r', type, source: { kind: 'node' as const, nodeId }, data: { nodeId, ...data }, eventId: `g:r:${sequence}`, sequence, emittedAt: `2026-12-${sequence <= 2 ? '01' : '31'}T00:00:0${sequence}.000Z` });
  const events = [
    ev(1, 'node-arrival', 'a', { visit: 1 }), ev(2, 'node-leave', 'a', { outcome: 'ok', nextNodeId: 'm' }),
    ev(3, 'node-arrival', 'm', { visit: 1 }), ev(4, 'node-leave', 'm', { nextNodeId: 'o' }),
    ev(5, 'node-arrival', 'o', { visit: 1 }), ev(6, 'node-leave', 'o', { outcome: 'done' }),
  ];
  test('recorded stop reason survives the feed to the canvas badge', async () => {
    const failedState = { ...state, nodes: [{ nodeId: 'a', ok: false, output: JSON.stringify({ outcome: 'fail' }) }] } as GraphRunState;
    const ledger = graphRunFeedLedger(failedState, [ev(1, 'node-arrival', 'a'), ev(2, 'node-leave', 'a', { outcome: 'fail', reason: 'The approval expired' })]);
    const { nodeBadgeText } = await import('../../../apps/pwa/src/components/workflows/run-overlay.js');
    expect(nodeBadgeText(runOverlay(overlayLedgerFromFeed(ledger as never, {}, null)).nodes.a!)).toBe('✗ failed · The approval expired');
  });
  test('ledger projection keeps the ledger seqs; the exit word is the declared outcome of the node record first, then the leave line', () => {
    const l = graphRunFeedLedger(state, events);
    expect(l.graphVersion).toBe('h1');
    expect(l.steps.filter((s) => s.type === 'node-exit').map((s) => [s.seq, (s as { outcome: string }).outcome])).toEqual([[2, 'ok'], [4, 'done'], [6, 'done']]);
    expect(l.steps.find((s) => s.type === 'edge-rerouted')).toMatchObject({ seq: 3, from: 'a', to: 'o', was: 'm', decider: 'captain' });
    expect(l.maps).toEqual({ m: { done: 12, total: 40 } });
    expect(l.roads).toEqual({ a: { road: 'browser', reason: 'The page is open.' } });
    expect(l.organRefs).toEqual({ o: { organ, gen }, o2: { organ, gen } });
  });
  test('the PWA folds the organ lines with foldStage → organ badge · replay before the organ shows none', () => {
    const l = graphRunFeedLedger(state, events);
    const policy = elanStagePolicy(workCanvasPolicy());
    const ledger = overlayLedgerFromFeed(l as never, { o: STAGE_LINES }, policy);
    const o = runOverlay(ledger);
    expect(o.nodes.o!.organ).toMatchObject({ organ, gen });
    expect(o.nodes.o!.organ!.elans).toBeGreaterThan(0);
    expect(o.nodes.o2).toBeUndefined(); // no lines fetched for o2 → no badge, not zeros
    expect(o.nodes.m!.map).toEqual({ done: 12, total: 40 });
    expect(o.nodes.a!.road).toEqual({ road: 'browser', reason: 'The page is open.' });
    expect(runOverlay(ledger, { uptoSeq: 2 }).nodes.a!.road).toBeUndefined();
    // seqs 1-2 are dated before the organ's lines → at that cut the organ had not happened yet
    expect(runOverlay(ledger, { uptoSeq: 2 }).nodes.o!.organ).toBeNull();
    // no policy → no badge (never zeros)
    expect(runOverlay(overlayLedgerFromFeed(l as never, { o: STAGE_LINES }, null)).nodes.o!.organ).toBeNull();
  });
});

afterAll(() => { process.chdir(startCwd); });


test('generic lifecycle markers and duplicate outcomes do not become diagnostics', () => {
  const state: GraphRunState = { graphId: 'fixture', runId: 'one', status: 'failed', path: [], nodes: [], executed: 0, dryRun: false, statePath: 'fixture' };
  const events = [
    { type: 'node-leave', sequence: 1, data: { nodeId: 'a', outcome: 'fail', reason: 'terminal' } },
    { type: 'node-leave', sequence: 2, data: { nodeId: 'b', outcome: 'fail', reason: 'fail' } },
    { type: 'node-leave', sequence: 3, data: { nodeId: 'c', outcome: 'fail', reason: 'no-outgoing-edge' } },
  ].map(e => ({ ...e, graphId: 'fixture', runId: 'one', source: { kind: 'node' }, eventId: `event-${e.sequence}`, emittedAt: 't' })) as import('../../graph-runner/graph-events.js').GraphEvent[];
  expect(graphRunFeedLedger(state, events).steps).toEqual([
    { seq: 1, ts: 't', type: 'node-exit', node: 'a', outcome: 'fail' },
    { seq: 2, ts: 't', type: 'node-exit', node: 'b', outcome: 'fail' },
    { seq: 3, ts: 't', type: 'node-exit', node: 'c', outcome: 'fail' },
  ]);
});

test('visit diagnostics stay attached to the matching leave, including a budget stop', () => {
  const state = { graphId: 'fixture', runId: 'one', status: 'failed', startedAt: 't', nodes: [
    { nodeId: 'step', ok: false, executed: true, exit: 1, error: 'Service unavailable.' },
    { nodeId: 'step', ok: false, executed: true, exit: 1, reason: 'Permission denied.' },
  ] } as GraphRunState;
  const events = [
    { type: 'node-leave', sequence: 1, data: { nodeId: 'step', outcome: 'fail', reason: 'terminal' } },
    { type: 'node-leave', sequence: 2, data: { nodeId: 'step', outcome: 'fail' } },
    { type: 'node-leave', sequence: 3, data: { nodeId: 'limit', reason: 'budget-exceeded' } },
  ].map(e => ({ ...e, graphId: 'fixture', runId: 'one', source: { kind: 'node' }, eventId: `event-${e.sequence}`, emittedAt: 't' })) as import('../../graph-runner/graph-events.js').GraphEvent[];
  expect(graphRunFeedLedger(state, events).steps).toEqual([
    { seq: 1, ts: 't', type: 'node-exit', node: 'step', outcome: 'fail', reason: 'Service unavailable.' },
    { seq: 2, ts: 't', type: 'node-exit', node: 'step', outcome: 'fail', reason: 'Permission denied.' },
    { seq: 3, ts: 't', type: 'node-exit', node: 'limit', outcome: 'budget-exceeded', reason: 'budget-exceeded' },
  ]);
});
