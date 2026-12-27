/**
 * CANVAS-RUN-OVERLAY proof (0.4.12 · ops-synthetic · WORKFLOW-CANVAS §9 ⊕ WEAVE-DYNAMIC-ELAN §2b · §3b).
 * C1 — node and edge badges are a projection of the run ledger only (done · running · rework with retry count · needs-human ·
 *      failed · map n/m); a past run can be replayed on the same canvas; an organ node opens the Elan stage.
 *      ⊕ §6 merge: appended nodes (purple dashed · seq badge · why card) · organ box badges read off foldStage (no recount).
 * E1 — a run on an older graph version → badges drawn on that version, banner «newer draft exists».
 * U1 — synthetic run ledger with a retry and a needs-human → matching badges.
 * Sim — seeded synthetic ledgers (random walks with retries · human stops · failures · appends · maps), every replay cut
 *       checked against an independent recount.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { act, create } from 'react-test-renderer';
import { ReactFlow } from '@xyflow/react';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import { NexusApiError, type NexusClient, type RunGraphDetail } from '@/nexus/client';
import type { RunStep } from '../../../../../src/self-implement/run-step-types';
import { foldStage, type StageLine } from '../../../../../src/work-canvas/elan-stage';
import { elanStagePolicy } from '../../../../../src/work-canvas/elan-stage-policy';
import { workCanvasPolicy } from '../../../../../src/work-canvas/work-policy';
import {
  nodeBadgeText, organBadge, organBadgeText, organStageTarget, outcomeState, pickRunGraph, replayStops, runOverlay, stoppedReason,
  type OverlayNodeState, type RunOverlayLedger,
} from './run-overlay';
import { RunGraphView } from './RunGraphView';
import { RunExitPill, runExitAnchor } from './TidyEdge';

const globals = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousWindow = globals.window;
globals.window = { addEventListener: () => undefined, removeEventListener: () => undefined };
globals.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => { if (previousWindow === undefined) delete globals.window; else globals.window = previousWindow; });

test('stopped node badge explains a budget exhaustion in plain words', () => {
  const ledger: RunOverlayLedger = { runId: 'one', graphVersion: 'v1', steps: [
    { seq: 1, ts: 't', type: 'node-exit', node: 'build', outcome: 'budget-exceeded' },
  ] };
  expect(nodeBadgeText(runOverlay(ledger).nodes.build!)).toContain('The run exceeded its budget');
});

test('stopped badges explain recorded status or say no reason was recorded', () => {
  const step: RunStep = { seq: 1, ts: 't', type: 'node-enter', node: 'build', visit: 1 };
  const badge = (status: string) => nodeBadgeText(runOverlay({ runId: 'r', graphVersion: null, status, steps: [step] }).nodes.build!);
  expect(badge('blocked')).toBe('⛔ blocked · No reason recorded');
  expect(badge('failed')).toBe('✗ failed · No reason recorded');
  expect(badge('cancelled')).toBe('✗ failed · The run was cancelled');
  expect(badge('budget-exceeded')).toBe('✗ failed · The run exceeded its budget');
  expect(badge('awaiting-approval')).toBe('✋ needs-human · Waiting for a person');
  const skipped = runOverlay({ runId: 'r', graphVersion: null, steps: [{ seq: 1, ts: 't', type: 'node-skipped', node: 'build', reason: 'Condition was false' }] });
  expect(nodeBadgeText(skipped.nodes.build!)).toBe('⤼ 건너뜀 · Condition was false');
  const emptySkip = runOverlay({ runId: 'r', graphVersion: null, steps: [{ seq: 1, ts: 't', type: 'node-skipped', node: 'build', reason: '' }] });
  expect(nodeBadgeText(emptySkip.nodes.build!)).toBe('⤼ 건너뜀 · No reason recorded');
  const replay = runOverlay({ runId: 'r', graphVersion: null, status: 'blocked', steps: [step, { seq: 2, ts: 't2', type: 'node-enter', node: 'review', visit: 1 }] }, { uptoSeq: 1 });
  expect(replay.nodes.build!.state).toBe('running');
  const retried = runOverlay({ runId: 'r', graphVersion: null, status: 'failed', steps: [step,
    { seq: 2, ts: 't2', type: 'node-exit', node: 'build', outcome: 'rework', reason: 'First attempt rejected' },
    { seq: 3, ts: 't3', type: 'node-enter', node: 'build', visit: 2 },
  ] });
  expect(nodeBadgeText(retried.nodes.build!)).not.toContain('First attempt rejected');
});

const T = (n: number) => new Date(Date.UTC(2026, 11, 11, 15, 0, n)).toISOString();
let seq = 0;
const enter = (node: string, visit: number): RunStep => ({ seq: ++seq, ts: T(seq), type: 'node-enter', node, visit });
const exit = (node: string, outcome: string): RunStep => ({ seq: ++seq, ts: T(seq), type: 'node-exit', node, outcome });
const edge = (from: string, to: string): RunStep => ({ seq: ++seq, ts: T(seq), type: 'edge-taken', from, to, via: 'outcome' });

const STAGE = (() => {
  const lines = readFileSync(join(import.meta.dir, '../../../../../test/fixtures/organ-events/kd-real4.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);
  return foldStage(lines, elanStagePolicy(workCanvasPolicy()));
})();

/** U1 scene: plan → build (rework once) → review → approve (parked on a person) · a map node · an organ node · one append. */
function u1Ledger(): RunOverlayLedger {
  seq = 0;
  const steps: RunStep[] = [
    enter('plan', 1), exit('plan', 'pass'), edge('plan', 'build'),
    enter('build', 1), exit('build', 'pass'), edge('build', 'review'),
    enter('review', 1), exit('review', 'rework'), edge('review', 'build'),
    enter('build', 2), exit('build', 'pass'), edge('build', 'review'),
    enter('review', 2), exit('review', 'pass'), edge('review', 'fanout'),
    enter('fanout', 1), exit('fanout', 'pass'), edge('fanout', 'research'),
    { seq: ++seq, ts: T(seq), type: 'node-added', node: 'source-check', kind: 'agent', decider: 'research-captain', reason: 'two sources disagree' },
    enter('research', 1), exit('research', 'pass'), edge('research', 'source-check'),
    enter('source-check', 1), exit('source-check', 'pass'), edge('source-check', 'approve'),
    enter('approve', 1),
  ];
  return { runId: 'run-u1', graphVersion: 'v-new', status: 'awaiting-approval', steps,
    maps: { fanout: { done: 12, total: 40 } }, organs: { research: STAGE } };
}

describe('U1 — synthetic ledger with a retry and a needs-human → matching badges', () => {
  const o = runOverlay(u1Ledger(), { currentVersion: 'v-new' });
  test('rework with retry count · needs-human at the parked node · done elsewhere', () => {
    // review said «rework» once (its own exit) → its retry; build was only sent back into → a revisit, never called a retry
    // 출처: 내부 문서 `WORKFLOW-CANVAS` §9 — u1Ledger 가 적은 걸음 수(build 2회 진입 · review 2회 진입 · review rework 출구 1)
    expect(o.nodes.review).toMatchObject({ state: 'done', visits: 2, retries: 1, revisits: 1 });
    // 출처: 내부 문서 `WORKFLOW-CANVAS` §9 — u1Ledger 가 적은 걸음 수(build 2회 진입 · review 2회 진입 · review rework 출구 1)
    expect(o.nodes.build).toMatchObject({ state: 'done', visits: 2, retries: 0, revisits: 1 });
    expect(nodeBadgeText(o.nodes.review!)).toBe('✓ done · ↺ 1 자동 재시도 · 재방문 1');
    expect(nodeBadgeText(o.nodes.build!)).toBe('✓ done · 재방문 1');
    expect(o.nodes.approve).toMatchObject({ state: 'needs-human', visits: 1 });
    expect(nodeBadgeText(o.nodes.approve!)).toContain('✋');
    expect(o.nodes.plan!.state).toBe('done');
    expect(o.newerDraft).toBe(false);
  });
  test('map n/m comes from the recorded map evidence', () => {
    expect(o.nodes.fanout!.map).toEqual({ done: 12, total: 40 });
    expect(nodeBadgeText(o.nodes.fanout!)).toContain('map 12/40');
  });
  test('edge badge = the exit name the run last left through', () => {
    expect(o.edges.find((e) => e.from === 'review' && e.to === 'build')).toMatchObject({ exit: 'rework' });
    expect(o.edges.find((e) => e.from === 'review' && e.to === 'fanout')).toMatchObject({ exit: 'pass' });
  });
});

describe('C1 — projection only · replay · organ → stage · appended nodes', () => {
  test('delivery progress distinguishes a blocked landing from completed stages', () => {
    seq = 0;
    const steps = [enter('implementation', 1), exit('implementation', 'pass'), edge('implementation', 'review'),
      enter('review', 1), exit('review', 'pass'), edge('review', 'judgment'),
      enter('judgment', 1), exit('judgment', 'pass'), edge('judgment', 'landing'),
      enter('landing', 1), exit('landing', 'blocked')];
    const ledger = { runId: 'delivery', graphVersion: null, status: 'blocked', steps };
    const { nodes } = runOverlay(ledger);
    expect(Object.values(nodes).map(b => [b.node, nodeBadgeText(b)])).toEqual([
      ['implementation', '✓ done'], ['review', '✓ done'], ['judgment', '✓ done'], ['landing', '⛔ blocked · No reason recorded'],
    ]);
    expect(runOverlay(ledger, { uptoSeq: 10 }).nodes.landing!.state).toBe('running');
  });

  test('running · failed · skipped from the ledger words', () => {
    seq = 0;
    const steps = [enter('a', 1), exit('a', 'fail'), edge('a', 'b'), enter('b', 1),
      { seq: ++seq, ts: T(seq), type: 'node-skipped', node: 'c', reason: 'when false' } as RunStep];
    const o = runOverlay({ runId: 'r', graphVersion: null, status: 'running', steps });
    expect(o.nodes.a!.state).toBe('failed');
    expect(o.nodes.b!.state).toBe('running');
    expect(o.nodes.c).toMatchObject({ state: 'skipped', skippedReason: 'when false' });
    expect(['needs-human', 'hitl'].map(outcomeState)).toEqual(['needs-human', 'needs-human']);
    expect(outcomeState('documents-only')).toBe('done');
  });

  test('a past run replays at every cut: the badge at a cut only knows the steps up to it', () => {
    const ledger = u1Ledger();
    const stops = replayStops(ledger);
    expect(stops.length).toBe(ledger.steps.length);
    const reviewEnter = ledger.steps.find((s) => s.type === 'node-enter' && s.node === 'review')!.seq;
    const early = runOverlay(ledger, { uptoSeq: reviewEnter });
    expect(early.nodes.review).toMatchObject({ state: 'running', visits: 1 });
    expect(early.nodes.approve).toBeUndefined();
    expect(early.appended).toEqual([]);
    expect(early.nodes.fanout).toBeUndefined();
    const end = runOverlay(ledger, { uptoSeq: stops.at(-1) });
    expect(end.nodes.approve!.state).toBe('needs-human');
  });

  test('replay never shows the organ\'s end state at an earlier cut (organAt folds to the cut, else no badge)', () => {
    const ledger = u1Ledger();
    const cut = ledger.steps.find((s) => s.type === 'node-enter' && s.node === 'research')!.seq;
    expect(runOverlay(ledger, { uptoSeq: cut }).nodes.research!.organ).toBeNull();
    const lines = readFileSync(join(import.meta.dir, '../../../../../test/fixtures/organ-events/kd-real4.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);
    const early = foldStage(lines.slice(0, 20), elanStagePolicy(workCanvasPolicy()));
    const seen: number[] = [];
    const o = runOverlay({ ...ledger, organAt: (node, upto) => { seen.push(upto); return node === 'research' ? early : null; } }, { uptoSeq: cut });
    expect(seen.includes(cut)).toBe(true);
    expect(seen.every((x) => x === cut)).toBe(true);
    expect(o.nodes.research!.organ).toEqual(organBadge(early));
    expect(o.nodes.research!.organ!.elans).toBeLessThanOrEqual(STAGE.order.length);
  });

  test('a label-less edge still places its run exit (route middle)', () => {
    expect(runExitAnchor({ label: null, points: [{ x: 0, y: 0 }, { x: 100, y: 40 }] })).toEqual({ x: 50, y: 24 });
    expect(runExitAnchor({ label: { text: 'pass', x: 10, y: 20, width: 30, height: 18 }, points: [] })).toEqual({ x: 10, y: 30 });
  });

  test('appended node: seq badge «+1» and the why card (who · why)', () => {
    const o = runOverlay(u1Ledger());
    expect(o.appended).toEqual([expect.objectContaining({ node: 'source-check', badge: '+1', who: 'research-captain', why: 'two sources disagree' })]);
    expect(o.nodes['source-check']!.appended?.badge).toBe('+1');
  });

  test('organ box badge = the folded stage\'s numbers · an organ node opens its stage', () => {
    const o = runOverlay(u1Ledger());
    const b = o.nodes.research!.organ!;
    expect(b.elans).toBe(STAGE.order.length);
    expect(b.gen).toBe(STAGE.gen);
    expect(b.organ).toBe(STAGE.organ);
    expect(b.asks).toBe(STAGE.order.filter((id) => STAGE.tiles[id]!.ask !== null).length);
    expect(b.recoveries).toBe(STAGE.order.filter((id) => STAGE.tiles[id]!.doctor).length);
    expect(b.captain).toBe(STAGE.captain ? STAGE.tiles[STAGE.captain]!.name : null);
    expect(organBadgeText(b)).toContain(`엘란 ${STAGE.order.length}`);
    expect(organStageTarget(o, 'research')).toEqual({ node: 'research', organ: STAGE.organ!, gen: STAGE.gen });
    expect(organStageTarget(o, 'plan')).toBeNull();
    expect(organBadge(STAGE)).toEqual(b);
  });
});

describe('gemini r-train — a rework exit that sends work back to an earlier node is not that node\'s retry · a label-less edge renders its exit', () => {
  test('A says rework → B (already visited) re-entered: B = revisit only, A = the retry', () => {
    seq = 0;
    const steps = [enter('b', 1), exit('b', 'pass'), edge('b', 'a'), enter('a', 1), exit('a', 'rework'), edge('a', 'b'), enter('b', 2), exit('b', 'pass')];
    const o = runOverlay({ runId: 'r', graphVersion: null, status: 'done', steps });
    expect(o.nodes.b).toMatchObject({ retries: 0, revisits: 1 });
    // A said rework but has not run again (yet) → rework state, no retry counted
    expect(o.nodes.a).toMatchObject({ retries: 0, revisits: 0, state: 'rework' });
    expect(nodeBadgeText(o.nodes.b!)).not.toContain('자동 재시도');
  });

  test('terra r-train — review → rework → build: no retry badge until review really runs again (replay cuts)', () => {
    const ledger = u1Ledger();
    const reworkExit = ledger.steps.find((s) => s.type === 'node-exit' && s.node === 'review' && s.outcome === 'rework')!.seq;
    const reEnter = ledger.steps.find((s) => s.type === 'node-enter' && s.node === 'review' && s.visit === 2)!.seq;
    const justAfter = runOverlay(ledger, { uptoSeq: reworkExit + 1 });
    expect(justAfter.nodes.review).toMatchObject({ state: 'rework', retries: 0 });
    expect(nodeBadgeText(justAfter.nodes.review!)).not.toContain('자동 재시도');
    const back = runOverlay(ledger, { uptoSeq: reEnter });
    expect(back.nodes.review).toMatchObject({ state: 'running', retries: 1, revisits: 1 });
  });

  test('the exit pill of a label-less edge renders with the ledger exit at the route middle', () => {
    let r!: ReturnType<typeof create>;
    act(() => { r = create(createElement(RunExitPill, { route: { from: 'a', to: 'b', label: null, points: [{ x: 0, y: 0 }, { x: 100, y: 40 }] }, runExit: 'rework' })); });
    const pill = r.root.findByProps({ 'data-testid': 'edge-run-exit-a-b' });
    expect(pill.children.join('')).toContain('rework');
    expect(pill.props.style.transform).toContain('translate(50px, 24px)');
    act(() => r.unmount());
  });
});

describe('E1 — a run on an older graph version', () => {
  test('badges drawn on that version, banner «newer draft exists»', () => {
    const ledger = { ...u1Ledger(), graphVersion: 'v-old' };
    const o = runOverlay(ledger, { currentVersion: 'v-new' });
    expect(o.newerDraft).toBe(true);
    const oldGraph = { id: 'g', v: 'old' };
    const newGraph = { id: 'g', v: 'new' };
    expect(pickRunGraph(ledger, { 'v-old': oldGraph }, newGraph, 'v-new')).toEqual({ graph: oldGraph, pinned: true, newerDraft: true });
    expect(pickRunGraph(ledger, {}, newGraph, 'v-new')).toEqual({ graph: newGraph, pinned: false, newerDraft: true });
    expect(pickRunGraph({ graphVersion: 'v-new' }, {}, newGraph, 'v-new')).toEqual({ graph: newGraph, pinned: true, newerDraft: false });
  });
});

// ── the canvas: RunGraphView draws the overlay (badges · banner · appended · organ → stage) ─────────────────────────────
const detail: RunGraphDetail = {
  id: 'weave', source: 'core', editable: false, graph_hash: 'v-new', entry_node: 'plan', terminal_nodes: ['approve'],
  nodes: ['plan', 'build', 'review', 'fanout', 'research', 'approve'].map((id) => ({ node_id: id, kind: 'agent', recipe: 'r', max_visits: 3 })),
  edges: [
    { from: 'plan', to: 'build' }, { from: 'build', to: 'review' }, { from: 'review', on: 'outcome', map: { rework: 'build', pass: 'fanout' } },
    { from: 'fanout', to: 'research' }, { from: 'research', to: 'approve' },
  ],
};
const oldDetail: RunGraphDetail = { ...detail, graph_hash: 'v-old', nodes: detail.nodes.filter((n) => n.node_id !== 'fanout'),
  edges: [{ from: 'plan', to: 'build' }, { from: 'build', to: 'review' }, { from: 'review', to: 'research' }, { from: 'research', to: 'approve' }] };

async function mount(props: NonNullable<Parameters<typeof RunGraphView>[0]>, extra: Record<string, unknown> = {}) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = {
    baseUrl: 'http://localhost',
    getRunGraphs: async () => ({ graphs: [{ id: 'weave', source: 'core' as const, editable: false, nodeCount: 6 }] }),
    getRunGraph: async () => detail, getRunGraphFlat: async () => detail,
    getRunGraphYaml: async () => ({ id: 'weave', source: 'core' as const, editable: false, yaml: '' }),
    getGraphKinds: async () => ({ kinds: [] }),
    ...extra,
  } as unknown as NexusClient;
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(NexusProvider, { client, queryClient: queries, children: createElement<NonNullable<Parameters<typeof RunGraphView>[0]>>(RunGraphView, props) })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return { r, done: async () => { await act(async () => r.unmount()); queries.clear(); } };
}

test('canvas selects recent runs and shows each stopped node and its reason', async () => {
  const feed = {
    getGraphRunFeed: async (id: string) => ({ id, runs: [
      { runId: 'newest', status: 'blocked', startedAt: '2026-12-24', finishedAt: null, graphVersion: 'v-new' },
      { runId: 'older', status: 'awaiting-approval', startedAt: '2026-12-23', finishedAt: null, graphVersion: 'v-new' },
    ] }),
    getGraphRunFeedRun: async (id: string, runId: string) => ({ id, ledger: {
      runId, graphId: id, graphVersion: 'v-new', status: runId === 'newest' ? 'blocked' : 'awaiting-approval', startedAt: null,
      steps: [{ seq: 1, ts: 't', type: 'node-enter', node: runId === 'newest' ? 'build' : 'approve', visit: 1 }],
      maps: {}, organRefs: {}, eventsUnreadable: false,
    } }),
  };
  const { r, done } = await mount({}, feed);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    const picker = r.root.findByProps({ 'aria-label': '지난 런 되감기' });
    expect(picker.findAllByType('option').map(option => option.children.join(''))).toEqual(['newest · 2026-12-24', 'older · 2026-12-23']);
    const node = (id: string) => r.root.findByType(ReactFlow).props.nodes.find((n: { id: string }) => n.id === id);
    expect(node('build').data.run.state).toBe('blocked');
    expect(nodeBadgeText(node('build').data.run)).toBe('⛔ blocked · No reason recorded');
    await act(async () => picker.props.onChange({ target: { value: '1' } }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(node('build').data.run).toBeUndefined();
    expect(node('approve').data.run.state).toBe('needs-human');
    expect(nodeBadgeText(node('approve').data.run)).toBe('✋ needs-human · Waiting for a person');
  } finally { await done(); }
});

test('a selected run with no event record says so and switching runs clears the notice', async () => {
  const feed = {
    getGraphRunFeed: async (id: string) => ({ id, runs: ['missing', 'unreadable', 'present'].map(runId => ({ runId, status: 'failed', startedAt: null })) }),
    getGraphRunFeedRun: async (id: string, runId: string) => ({ id, ledger: { runId, graphId: id, graphVersion: 'v-new', status: 'failed', startedAt: null,
      steps: [], maps: {}, organRefs: {}, eventsUnreadable: runId === 'unreadable', eventsMissing: runId === 'missing' } }),
  };
  const { r, done } = await mount({}, feed);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(r.root.findByProps({ 'data-testid': 'run-record-notice' }).children.join('')).toBe('No event record is available for this run.');
    await act(async () => r.root.findByProps({ 'aria-label': '지난 런 되감기' }).props.onChange({ target: { value: '1' } }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(r.root.findByProps({ 'data-testid': 'run-record-notice' }).children.join('')).toBe('Could not read the event record for this run.');
    await act(async () => r.root.findByProps({ 'aria-label': '지난 런 되감기' }).props.onChange({ target: { value: '2' } }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(r.root.findAllByProps({ 'data-testid': 'run-record-notice' })).toHaveLength(0);
  } finally { await done(); }
});

test('a run that has disappeared says no record, not a read failure', async () => {
  const { r, done } = await mount({}, {
    getGraphRunFeed: async (id: string) => ({ id, runs: [{ runId: 'gone', status: 'failed' }] }),
    getGraphRunFeedRun: async () => { throw new NexusApiError(404, '/run-feed/gone', { error: 'not-found' }); },
  });
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(r.root.findAll(n => n.props.role === 'alert' && n.children.includes('No record is available for this run.'))).toHaveLength(1);
  } finally { await done(); }
});

describe('RUN-FEED — without a runs prop the canvas reads the daemon run feed', () => {
  test('list → newest run ledger → organ lines folded by foldStage → badges', async () => {
    const u1 = u1Ledger();
    const asked: string[] = [];
    const lines = readFileSync(join(import.meta.dir, '../../../../../test/fixtures/organ-events/kd-real4.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    const feed = {
      getGraphRunFeed: async (id: string) => { asked.push(`list:${id}`); return { id, runs: [{ runId: u1.runId, status: 'awaiting-approval', startedAt: null, finishedAt: null, graphVersion: 'v-new' }] }; },
      getGraphRunFeedRun: async (id: string, runId: string) => { asked.push(`run:${id}:${runId}`); return { id, ledger: {
        runId, graphId: id, graphVersion: 'v-new', status: 'awaiting-approval', startedAt: null, steps: u1.steps, maps: u1.maps,
        organRefs: { research: { organ: STAGE.organ, gen: STAGE.gen } }, eventsUnreadable: false } }; },
      getOrganEvents: async (organ: string) => { asked.push(`organ:${organ}`); return { organ, gen: STAGE.gen, events: lines }; },
      getStagePolicy: async () => ({ policy: elanStagePolicy(workCanvasPolicy()) }),
    };
    const { r, done } = await mount({}, feed);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(asked).toEqual(['list:weave', `run:weave:${u1.runId}`, `organ:${STAGE.organ}`]);
    const flow = r.root.findByType(ReactFlow);
    const data = (id: string) => flow.props.nodes.find((n: { id: string }) => n.id === id)?.data;
    expect(data('review').run).toMatchObject({ retries: 1 });
    expect(data('approve').run.state).toBe('needs-human');
    expect(data('fanout').run.map).toEqual({ done: 12, total: 40 });
    expect(data('research').run.organ).toMatchObject({ organ: STAGE.organ, gen: STAGE.gen, elans: STAGE.order.length });
    expect(r.root.findAll((n) => n.props['data-testid'] === 'run-overlay-bar')).toHaveLength(1);
    await done();
  });
});

describe('RUN-FEED review r1 — picker survives a failed ledger · graph switch resets the run and the cut', () => {
  const u1 = u1Ledger();
  const wire = (id: string, runId: string) => ({ id, ledger: { runId, graphId: id, graphVersion: 'v-new', status: 'awaiting-approval', startedAt: null,
    steps: u1.steps, maps: u1.maps, organRefs: {}, eventsUnreadable: false } });
  const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); }); };
  test('the first run\'s ledger fails → error shown, picker stays → the second run draws', async () => {
    const feed = {
      getGraphRunFeed: async (id: string) => ({ id, runs: ['broken', 'good'].map((runId) => ({ runId, status: 'done', startedAt: null, finishedAt: null, graphVersion: 'v-new' })) }),
      getGraphRunFeedRun: async (id: string, runId: string) => { if (runId === 'broken') throw new Error('500'); return wire(id, runId); },
    };
    const { r, done } = await mount({}, feed);
    await flush();
    expect(r.root.findAll((n) => n.props.role === 'alert' && n.children.some((c) => typeof c === 'string' && c.includes('Could not load the record')))).toHaveLength(1);
    const picker = r.root.findByProps({ 'aria-label': '지난 런 되감기' });
    await act(async () => picker.props.onChange({ target: { value: '1' } }));
    await flush();
    const flow = r.root.findByType(ReactFlow);
    expect(flow.props.nodes.find((n: { id: string }) => n.id === 'review').data.run).toMatchObject({ retries: 1 });
    await done();
  });

  test('cloning («Edit a copy») moves to the copy at its newest run, whole ledger', async () => {
    const asked: string[] = [];
    let cloned = false;
    const feed = {
      getRunGraphs: async () => ({ graphs: [{ id: 'weave', source: 'core' as const, editable: false, nodeCount: 6 },
        ...(cloned ? [{ id: 'weave-mine', source: 'mine' as const, editable: false, nodeCount: 6 }] : [])] }),
      getRunGraph: async (id: string) => ({ ...detail, id }), getRunGraphFlat: async (id: string) => ({ ...detail, id }),
      cloneRunGraph: async (_id: string, newId: string) => { cloned = true; return { id: newId, source: 'mine', editable: true, clonedFrom: 'weave' }; },
      getGraphRunFeed: async (id: string) => ({ id, runs: ['r0', 'r1'].map((runId) => ({ runId: `${id}-${runId}`, status: 'done', startedAt: null, finishedAt: null, graphVersion: 'v-new' })) }),
      getGraphRunFeedRun: async (id: string, runId: string) => { asked.push(runId); return wire(id, runId); },
    };
    const { r, done } = await mount({}, feed);
    await flush();
    await act(async () => r.root.findByProps({ 'aria-label': '지난 런 되감기' }).props.onChange({ target: { value: '1' } }));
    await flush();
    await act(async () => r.root.findByProps({ 'aria-label': '걸음 되감기' }).props.onChange({ target: { value: '2' } }));
    await flush();
    const copy = r.root.findAllByType('button').find((b) => b.children.includes('Edit a copy'))!;
    await act(async () => copy.props.onClick());
    await flush();
    expect(asked.at(-1)).toBe('weave-mine-r0');
    expect(r.root.findByProps({ 'aria-label': '지난 런 되감기' }).props.value).toBe(0);
    const bar = r.root.findByProps({ 'data-testid': 'run-overlay-bar' }).findAll((n) => typeof n.children[0] === 'string').map((n) => n.children.join('')).join(' ');
    const last = u1.steps.at(-1)!.seq;
    expect(bar).toContain(`${last}/${last}`);
    await done();
  });

  test('switching graphs starts again at the newest run, whole ledger', async () => {
    const asked: string[] = [];
    const feed = {
      getRunGraphs: async () => ({ graphs: ['weave', 'other'].map((id) => ({ id, source: 'core' as const, editable: false, nodeCount: 6 })) }),
      getRunGraph: async (id: string) => ({ ...detail, id }), getRunGraphFlat: async (id: string) => ({ ...detail, id }),
      getGraphRunFeed: async (id: string) => ({ id, runs: ['r0', 'r1'].map((runId) => ({ runId: `${id}-${runId}`, status: 'done', startedAt: null, finishedAt: null, graphVersion: 'v-new' })) }),
      getGraphRunFeedRun: async (id: string, runId: string) => { asked.push(runId); return wire(id, runId); },
    };
    const { r, done } = await mount({}, feed);
    await flush();
    await act(async () => r.root.findByProps({ 'aria-label': '지난 런 되감기' }).props.onChange({ target: { value: '1' } }));
    await flush();
    await act(async () => r.root.findByProps({ 'aria-label': '걸음 되감기' }).props.onChange({ target: { value: '2' } }));
    await flush();
    const other = r.root.findAllByType('button').find((b) => b.findAll((n) => n.children.includes('other')).length > 0)!;
    await act(async () => other.props.onClick());
    await flush();
    expect(asked.at(-1)).toBe('other-r0');
    expect(r.root.findByProps({ 'aria-label': '지난 런 되감기' }).props.value).toBe(0);
    const bar = r.root.findByProps({ 'data-testid': 'run-overlay-bar' }).findAll((n) => typeof n.children[0] === 'string').map((n) => n.children.join('')).join(' ');
    const last = u1.steps.at(-1)!.seq;
    expect(bar).toContain(`${last}/${last}`);
    await done();
  });
});

describe('C1 ⊕ E1 on the canvas (RunGraphView)', () => {
  test('node badges · appended node · organ → stage · exit on edges', async () => {
    const opened: unknown[] = [];
    const { r, done } = await mount({ runs: [u1Ledger()], onOpenStage: (t) => opened.push(t) });
    const flow = r.root.findByType(ReactFlow);
    const data = (id: string) => flow.props.nodes.find((n: { id: string }) => n.id === id)?.data;
    expect(data('review').run).toMatchObject({ state: 'done', retries: 1 });
    expect(data('approve').run.state).toBe('needs-human');
    expect(data('source-check').run.appended.badge).toBe('+1');
    expect(flow.props.edges.find((e: { source: string; target: string }) => e.source === 'review' && e.target === 'build').data.runExit).toBe('rework');
    data('research').onOpenStage();
    expect(opened).toEqual([{ node: 'research', organ: STAGE.organ, gen: STAGE.gen }]);
    expect(r.root.findAll((n) => n.props['data-testid'] === 'run-overlay-newer-draft')).toHaveLength(0);
    await done();
  });

  test('E1: an older run is drawn on its version with the «새 초안 있음» banner', async () => {
    const ledger = { ...u1Ledger(), graphVersion: 'v-old', maps: {}, steps: u1Ledger().steps.filter((s) => !('node' in s && s.node === 'fanout') && !(s.type === 'edge-taken' && (s.to === 'fanout' || s.from === 'fanout'))) };
    const { r, done } = await mount({ runs: [ledger], graphVersions: { 'v-old': oldDetail } });
    const flow = r.root.findByType(ReactFlow);
    const ids = flow.props.nodes.map((n: { id: string }) => n.id);
    expect(ids).not.toContain('fanout');
    expect(ids).toContain('source-check');
    const banner = r.root.findByProps({ 'data-testid': 'run-overlay-newer-draft' });
    expect(JSON.stringify(banner.children)).toContain('새 초안 있음');
    expect(flow.props.nodes.find((n: { id: string }) => n.id === 'review').data.run).toMatchObject({ retries: 1 });
    await done();
  });

  test('E1: the old version is not at hand → no badges on the open graph, the banner says why', async () => {
    const { r, done } = await mount({ runs: [{ ...u1Ledger(), graphVersion: 'v-gone' }] });
    const flow = r.root.findByType(ReactFlow);
    expect(flow.props.nodes.every((n: { data: { run?: unknown } }) => n.data.run === undefined)).toBe(true);
    expect(flow.props.nodes.map((n: { id: string }) => n.id)).not.toContain('source-check');
    expect(flow.props.edges.every((e: { data?: { runExit?: string } }) => e.data?.runExit === undefined)).toBe(true);
    const banner = r.root.findByProps({ 'data-testid': 'run-overlay-newer-draft' });
    expect(JSON.stringify(banner.children)).toContain('그 판 그래프가 없다');
    await done();
  });
});

// ── sim: seeded random walks ─────────────────────────────────────────────────────────────────────────────────────────────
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

export const SIM_SEEDS = 150;
describe(`sim — ${SIM_SEEDS} seeded synthetic run ledgers`, () => {
  test('at every replay cut the badges equal an independent recount of the ledger', () => {
    const NODES = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'];
    let pass = 0; let cuts = 0;
    const seen = { rework: 0, revisit: 0, needsHuman: 0, failed: 0, appended: 0, running: 0 };
    for (let s = 1; s <= SIM_SEEDS; s++) {
      const r = rng(s);
      seq = 0;
      const steps: RunStep[] = [];
      const visits: Record<string, number> = {};
      let at = 0; let status = 'done'; let appended = 0;
      for (let hop = 0; hop < 14; hop++) {
        const node = NODES[at] ?? `grown-${appended}`;
        visits[node] = (visits[node] ?? 0) + 1;
        steps.push(enter(node, visits[node]!));
        const roll = r();
        if (hop === 13 || roll < 0.06) { status = roll < 0.03 ? 'awaiting-approval' : 'running'; break; }
        const outcome = roll < 0.25 && at > 0 ? 'rework' : roll < 0.3 ? 'fail' : 'pass';
        steps.push(exit(node, outcome));
        if (outcome === 'fail') { status = 'failed'; break; }
        if (r() < 0.1) { appended++; steps.push({ seq: ++seq, ts: T(seq), type: 'node-added', node: `grown-${appended}`, kind: 'agent', decider: 'sim', reason: `seed ${s}` }); }
        const next = outcome === 'rework' ? at - 1 : at + 1;
        if (next >= NODES.length) break;
        steps.push(edge(node, NODES[next]!));
        at = next;
      }
      const ledger: RunOverlayLedger = { runId: `sim-${s}`, graphVersion: `v${s % 3}`, status, steps };
      let ok = true;
      for (const cut of replayStops(ledger)) {
        cuts++;
        const part = steps.filter((x) => x.seq <= cut);
        const o = runOverlay(ledger, { uptoSeq: cut, currentVersion: 'v0' });
        const whole = cut === steps.at(-1)!.seq;
        for (const node of new Set(part.filter((x) => x.type === 'node-enter').map((x) => (x as { node: string }).node))) {
          const own = part.filter((x) => 'node' in x && x.node === node && (x.type === 'node-enter' || x.type === 'node-exit'));
          const enters = own.filter((x) => x.type === 'node-enter').length;
          // retries: re-entries right after this node's own rework exit; revisits: every re-entry
          const retries = own.filter((x, i) => x.type === 'node-enter' && i > 0 && own[i - 1]!.type === 'node-exit'
            && outcomeState((own[i - 1] as { outcome: string }).outcome) === 'rework').length;
          const last = own.at(-1)!;
          let want: OverlayNodeState = last.type === 'node-enter' ? 'running' : outcomeState((last as { outcome: string }).outcome);
          if (last.type === 'node-enter' && whole && status === 'awaiting-approval') want = 'needs-human';
          const b = o.nodes[node]!;
          if (b.visits !== enters || b.retries !== retries || b.revisits !== enters - 1 || b.state !== want) ok = false;
        }
        if (o.appended.length !== part.filter((x) => x.type === 'node-added').length) ok = false;
        if (o.newerDraft !== (ledger.graphVersion !== 'v0')) ok = false;
      }
      const end = runOverlay(ledger);
      for (const b of Object.values(end.nodes)) {
        if (b.retries > 0) seen.rework++;
        if (b.revisits > 0) seen.revisit++;
        if (b.state === 'needs-human') seen.needsHuman++;
        if (b.state === 'failed') seen.failed++;
        if (b.state === 'running') seen.running++;
      }
      seen.appended += end.appended.length;
      expect({ seed: s, ok }).toEqual({ seed: s, ok: true });
      if (ok) pass++;
    }
    expect(pass).toBe(SIM_SEEDS);
    // the walks covered every badge kind
    for (const k of Object.keys(seen) as Array<keyof typeof seen>) expect(seen[k]).toBeGreaterThan(0);
    console.log(`run-overlay sim: seeds ${SIM_SEEDS} · pass ${pass} · replay cuts ${cuts} · badges ${JSON.stringify(seen)}`);
  });
});

describe('named synthetic overlay seeds', () => {
  test('seed-ledger-statuses', () => {
    const o = runOverlay({ runId: 'one', graphVersion: 'v1', steps: [
      { seq: 1, ts: 't1', type: 'node-enter', node: 'a', visit: 1 },
      { seq: 2, ts: 't2', type: 'node-exit', node: 'a', outcome: 'pass' },
      { seq: 3, ts: 't3', type: 'edge-taken', from: 'a', to: 'b', via: 'outcome' },
      { seq: 4, ts: 't4', type: 'node-enter', node: 'b', visit: 1 },
    ] });
    expect(o.nodes.a).toMatchObject({ state: 'done', seq: 2 });
    expect(o.nodes.b).toMatchObject({ state: 'running', seq: 4 });
    expect(o.edges).toEqual([{ from: 'a', to: 'b', exit: 'pass', seq: 3 }]);
  });

  test('seed-rework-retry', () => {
    const o = runOverlay({ runId: 'two', graphVersion: 'v1', steps: [
      { seq: 1, ts: 't1', type: 'node-enter', node: 'retry', visit: 1 },
      { seq: 2, ts: 't2', type: 'node-exit', node: 'retry', outcome: 'rework' },
      { seq: 3, ts: 't3', type: 'node-enter', node: 'retry', visit: 2 },
      { seq: 4, ts: 't4', type: 'node-exit', node: 'retry', outcome: 'rework' },
      { seq: 5, ts: 't5', type: 'node-exit', node: 'human', outcome: 'needs-human' },
      { seq: 6, ts: 't6', type: 'node-exit', node: 'failure', outcome: 'failed' },
    ] });
    expect(o.nodes.retry).toMatchObject({ state: 'rework', visits: 2, retries: 1, revisits: 1, outcome: 'rework', seq: 4 });
    expect(nodeBadgeText(o.nodes.retry!)).toBe('↺ rework · Returned for another attempt · ↺ 1 자동 재시도 · 재방문 1');
    expect(o.nodes.human?.state).toBe('needs-human');
    expect(o.nodes.failure?.state).toBe('failed');
    expect(o.edges).toEqual([]);
  });

  test('seed-map-progress', () => {
    const ledger: RunOverlayLedger = { runId: 'three', graphVersion: 'v1', maps: { map: { done: 2, total: 5 } }, steps: [
      { seq: 1, ts: 't1', type: 'node-enter', node: 'map', visit: 1 },
      { seq: 2, ts: 't2', type: 'node-exit', node: 'map', outcome: 'pass' },
    ] };
    expect(runOverlay(ledger).nodes.map).toMatchObject({ state: 'done', map: { done: 2, total: 5 } });
    expect(runOverlay(ledger).edges).toEqual([]);
    expect(runOverlay(ledger, { uptoSeq: 1 }).nodes.map).toMatchObject({ state: 'running', map: null });
  });

  test('unmatched-input preserves main behavior', () => {
    const ledger: RunOverlayLedger = { runId: 'baseline', graphVersion: 'v1', steps: [
      { seq: 1, ts: 't', type: 'node-enter', node: 'a', visit: 1 },
      { seq: 2, ts: 't', type: 'priority-changed', node: 'z', from: 1, to: 2, decider: 'test', reason: 'test' },
    ] };
    expect(replayStops(ledger)).toEqual([1, 2]);
    expect(runOverlay(ledger)).toEqual({ runId: 'baseline', graphVersion: 'v1', newerDraft: false, upto: 2, lastSeq: 2, finished: false,
      nodes: { a: { node: 'a', state: 'running', visits: 1, retries: 0, revisits: 0, outcome: null, enteredAt: 't',
        map: null, appended: null, organ: null, skippedReason: null, seq: 1 } }, edges: [], appended: [], rerouted: [] });
  });
});

test('a weave-record union opens in the real stage without an organ fetch', async () => {
  const asked: string[] = [];
  const steps: RunStep[] = [{ seq: 1, ts: '2026-12-24T00:00:00.000Z', type: 'node-enter', node: 'research', visit: 1 }];
  const feed = {
    getGraphRunFeed: async (id: string) => ({ id, runs: [{ runId: 'union-run', status: 'done', startedAt: null, finishedAt: null, graphVersion: 'v-new' }] }),
    getGraphRunFeedRun: async (id: string) => ({ id, ledger: { runId: 'union-run', graphId: id, graphVersion: 'v-new', status: 'done', startedAt: null,
      steps, maps: {}, organRefs: {}, eventsUnreadable: false, stageLines: { research: [
        { seq: 2, organ: 'union-run', gen: 1, type: 'organ.formed', title: 'Research union' },
        { seq: 3, organ: 'union-run', gen: 1, type: 'member.joined', member: { id: 'reader-a' } },
        { seq: 4, organ: 'union-run', gen: 1, type: 'member.joined', member: { id: 'reader-b' } },
      ] } } }),
    getOrganEvents: async () => { asked.push('organ'); throw new Error('unexpected organ read'); },
    getStagePolicy: async () => ({ policy: elanStagePolicy(workCanvasPolicy()) }),
  };
  const { r, done } = await mount({}, feed);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    const flow = r.root.findByType(ReactFlow);
    const data = flow.props.nodes.find((n: { id: string }) => n.id === 'research').data;
    expect(data.run.organ).toMatchObject({ organ: 'union-run', captain: null, elans: 2 });
    await act(async () => { data.onOpenStage(); });
    expect(r.root.findAll(n => n.props['data-elanous-stage-tile'] !== undefined).map(n => n.props['data-elanous-stage-tile'])).toEqual(['reader-a', 'reader-b']);
    expect(asked).toEqual([]);
  } finally { await done(); }
});

test('a captain fleet from the weave record opens with its captain and members', async () => {
  const steps: RunStep[] = [{ seq: 1, ts: '2026-12-24T00:00:00.000Z', type: 'node-enter', node: 'research', visit: 1 }];
  const feed = {
    getGraphRunFeed: async (id: string) => ({ id, runs: [{ runId: 'fleet-run', status: 'done', startedAt: null, finishedAt: null, graphVersion: 'v-new' }] }),
    getGraphRunFeedRun: async (id: string) => ({ id, ledger: { runId: 'fleet-run', graphId: id, graphVersion: 'v-new', status: 'done', startedAt: null,
      steps, maps: {}, organRefs: {}, eventsUnreadable: false, stageLines: { research: [
        { seq: 2, organ: 'fleet-run', gen: 1, type: 'organ.formed', title: 'Fleet', depts: { captain: { elan: 'captain' } } },
        { seq: 3, organ: 'fleet-run', gen: 1, type: 'member.joined', member: { id: 'maker' } },
        { seq: 4, organ: 'fleet-run', gen: 1, type: 'member.joined', member: { id: 'checker' } },
      ] } } }),
    getStagePolicy: async () => ({ policy: elanStagePolicy(workCanvasPolicy()) }),
  };
  const { r, done } = await mount({}, feed);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    const data = r.root.findByType(ReactFlow).props.nodes.find((n: { id: string }) => n.id === 'research').data;
    expect(data.run.organ).toMatchObject({ captain: 'captain', elans: 3 });
    await act(async () => { data.onOpenStage(); });
    const tiles = r.root.findAll(n => n.props['data-elanous-stage-tile'] !== undefined);
    expect(tiles.map(n => n.props['data-elanous-stage-tile'])).toEqual(['captain', 'maker', 'checker']);
    expect(tiles.filter(n => n.props['data-captain'] !== undefined).map(n => n.props['data-elanous-stage-tile'])).toEqual(['captain']);
  } finally { await done(); }
});

test('stopped visit keeps its reason only until the next visit and replay does not see the future', () => {
  const ledger: RunOverlayLedger = { runId: 'reason-replay', graphVersion: null, steps: [
    { seq: 1, ts: 't', type: 'node-enter', node: 'review', visit: 1 },
    { seq: 2, ts: 't', type: 'node-exit', node: 'review', outcome: 'failed', reason: 'Network unavailable.' },
    { seq: 3, ts: 't', type: 'node-enter', node: 'review', visit: 2 },
    { seq: 4, ts: 't', type: 'node-exit', node: 'review', outcome: 'blocked', reason: 'awaiting-approval' },
  ] };
  expect(stoppedReason(runOverlay(ledger, { uptoSeq: 1 }).nodes.review!)).toBeNull();
  expect(stoppedReason(runOverlay(ledger, { uptoSeq: 2 }).nodes.review!)).toBe('Network unavailable.');
  expect(stoppedReason(runOverlay(ledger, { uptoSeq: 3 }).nodes.review!)).toBeNull();
  expect(stoppedReason(runOverlay(ledger).nodes.review!)).toBe('The run is waiting for approval.');
  const missing = runOverlay({ ...ledger, steps: [{ seq: 1, ts: 't', type: 'node-exit', node: 'review', outcome: 'failed' }] });
  expect(stoppedReason(missing.nodes.review!)).toBe('No reason was recorded.');
});
