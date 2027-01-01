// WEAVE-PLAY-CANVAS — a deterministic fake Play door for the canvas tests and the sim scene `WEAVE-PLAY-CANVAS`.
// It answers the wire (src/nexus/api/weave-play-wire.ts) for one small weave: intake → draft → review →(pass) publish
// / →(fail) escalate. No network, no runner — the canvas side is what is under test; the real door is the core PR's.
import { createFakeWorld } from '../../../../../src/ux-sim/simkit/fake-world';
import type { RunStep } from '../../../../../src/self-implement/run-step-types';
import type { EdgeAxis, EdgeReport, EdgeRow, PlayAssumptionsDoc, PlayRequest, PlayResponse, PlayResult } from '../../../../../src/nexus/api/weave-play-wire';
import type { CanvasGraph } from './graph-canvas-model';
import type { WeavePlayClient } from '../../lib/weave-play-api';

export const FAKE_GRAPH_ID = 'weave-play-demo';

export const FAKE_GRAPH: CanvasGraph = {
  graphId: FAKE_GRAPH_ID, entry: 'intake', terminals: ['publish', 'escalate'],
  nodes: [
    { id: 'intake', kind: 'agent', recipe: '', maxVisits: 1, x: 0, y: 0 },
    { id: 'draft', kind: 'agent', recipe: '', maxVisits: 2, x: 200, y: 0, extra: { with: { tone: 'formal', maxWords: 120 } } },
    { id: 'review', kind: 'judge', recipe: '', maxVisits: 2, x: 400, y: 0 },
    { id: 'publish', kind: 'agent', recipe: '', maxVisits: 1, x: 600, y: 0 },
    { id: 'escalate', kind: 'hitl', recipe: '', maxVisits: 1, x: 600, y: 120 },
  ],
  edges: [
    { from: 'intake', to: 'draft', outcome: '' },
    { from: 'draft', to: 'review', outcome: '' },
    { from: 'review', to: 'publish', outcome: 'pass' },
    { from: 'review', to: 'escalate', outcome: 'fail' },
  ],
};

export const FAKE_ASSUMPTIONS: PlayAssumptionsDoc = {
  apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: FAKE_GRAPH_ID, default: '기본',
  sets: [
    { name: '기본', seed: 1, llm: 'replay', trigger: { topic: 'release notes' }, stubs: { review: { outcome: 'pass' } } },
    { name: '거절', seed: 1, llm: 'replay', trigger: { topic: 'release notes' }, stubs: { review: { outcome: 'fail' } }, failFirst: { 'notify.channel@1': 1 } },
  ],
};

const ORDER = ['intake', 'draft', 'review'] as const;
const AXES: readonly EdgeAxis[] = ['node-fail', 'node-timeout', 'flaky-boundary', 'empty-trigger', 'clock-skew'];

type FakePlayClient = Required<Pick<WeavePlayClient,
  'compareWeavePlayAb' | 'playWeave' | 'getWeavePlay' | 'getWeavePlayAssumptions' | 'putWeavePlayAssumptions'
>>;

export interface FakePlayDoor {
  readonly client: FakePlayClient;
  /** Every PlayRequest the door saw, in order (the tests read the request shapes here). */
  readonly requests: PlayRequest[];
  readonly plays: Map<string, PlayResult>;
}

/** A fake door; `seed` moves ids, the fake clock and which edge row fails (one in every `count`). */
export function fakePlayDoor(seed: number): FakePlayDoor {
  const requests: PlayRequest[] = [];
  const world = createFakeWorld({ journal: () => requests });
  const plays = new Map<string, PlayResult>();
  let n = 0;
  const clock = (seq: number) => new Date(Date.UTC(2026, 11, 12, 0, 0, seed) + seq * 1000).toISOString();

  const walk = (nodes: readonly string[], exit: string, startSeq: number): RunStep[] => {
    const steps: RunStep[] = [];
    let seq = startSeq;
    nodes.forEach((node, i) => {
      steps.push({ seq: ++seq, ts: clock(seq), type: 'node-enter', node, visit: 1 });
      // A person-node parks the Play: entered, never exited (the overlay reads «needs-human» off the run status).
      if (node === 'escalate') return;
      const outcome = node === 'review' ? exit : 'done';
      steps.push({ seq: ++seq, ts: clock(seq), type: 'node-exit', node, outcome });
      const next = nodes[i + 1];
      if (next) steps.push({ seq: ++seq, ts: clock(seq), type: 'edge-taken', from: node, to: next, via: outcome });
    });
    return steps;
  };

  const play = (req: PlayRequest): PlayResponse => {
    const setName = req.set ?? FAKE_ASSUMPTIONS.default ?? '기본';
    const set = FAKE_ASSUMPTIONS.sets.find((s) => s.name === setName);
    if (!set) return { ok: false, error: `가정 세트 '${setName}' 가 없습니다`, lines: FAKE_ASSUMPTIONS.sets.map((s) => s.name) };
    const exit = createFakeWorld(set).stubFor('review')?.outcome ?? 'pass';
    const end = exit === 'pass' ? 'publish' : 'escalate';
    const path = [...ORDER, end];

    if (req.continuePlayId) {
      const prev = plays.get(req.continuePlayId);
      if (!prev || prev.status !== 'paused' || !prev.pausedAt) return { ok: false, error: '이어 돌릴 멈춘 플레이가 없습니다' };
      const rest = path.slice(path.indexOf(prev.pausedAt));
      const lastSeq = prev.steps.at(-1)?.seq ?? 0;
      const interventions = req.override ? [...prev.interventions, {
        seq: lastSeq + 1, node: req.override.node, by: 'canvas', at: clock(lastSeq + 1),
        before: Object.fromEntries(Object.keys(req.override.with).map((k) => [k, (FAKE_GRAPH.nodes.find((x) => x.id === req.override!.node)?.extra?.with as Record<string, unknown> | undefined)?.[k]])),
        after: req.override.with, ...(req.override.why ? { why: req.override.why } : {}),
      }] : prev.interventions;
      const steps = [...prev.steps, ...walk(rest, exit, lastSeq + 1)];
      const result: PlayResult = { ...prev, status: end === 'publish' ? 'done' : 'needs-human', steps, interventions, outputs: outputsFor(end, req.override?.with) };
      delete (result as { pausedAt?: string }).pausedAt;
      plays.set(prev.playId, result);
      return { ok: true, play: result };
    }

    const from = req.from && path.includes(req.from) ? req.from : path[0]!;
    let nodes = path.slice(path.indexOf(from));
    let paused: string | undefined;
    if (req.stopBefore && nodes.includes(req.stopBefore)) { paused = req.stopBefore; nodes = nodes.slice(0, nodes.indexOf(req.stopBefore)); }
    const playId = `play-${seed}-${++n}`;
    const result: PlayResult = {
      playId, runId: `run-${playId}`, graphId: FAKE_GRAPH_ID, graphHash: `h${seed}`, universe: 'sim', set: setName,
      status: paused ? 'paused' : end === 'publish' ? 'done' : 'needs-human',
      ...(paused ? { pausedAt: paused } : {}), ...(req.from ? { from: req.from } : {}),
      steps: walk(nodes, exit, 0), outputs: paused ? [] : outputsFor(end), interventions: [], costUsd: 0,
      llmCalls: { replayed: nodes.length, stubbed: 0, live: 0 },
    };
    plays.set(playId, result);
    let edges: EdgeReport | undefined;
    if (req.edges) {
      const rows: EdgeRow[] = Array.from({ length: req.edges.count }, (_, i) => {
        const pass = (req.edges!.seed + i) % req.edges!.count !== 0;
        const rowPlay: PlayResult = { ...result, playId: `${playId}-e${i + 1}`, runId: `run-${playId}-e${i + 1}`,
          status: pass ? result.status : 'failed', outputs: [] };
        plays.set(rowPlay.playId, rowPlay);
        return {
          id: `e${i + 1}`, seed: req.edges!.seed + i, axis: AXES[i % AXES.length]!, target: ORDER[i % ORDER.length]!, status: rowPlay.status,
          invariants: { settled: true, visitsWithinCap: true, effectsOnce: pass }, pass, playId: rowPlay.playId,
        };
      });
      const passed = rows.filter((r) => r.pass).length;
      edges = { count: rows.length, seed: req.edges.seed, passed, rate: rows.length ? passed / rows.length : 0, rows };
    }
    return { ok: true, play: result, ...(edges ? { edges } : {}) };
  };

  const client: FakePlayClient = {
    compareWeavePlayAb: async () => ({ ok: false, error: 'A/B comparison is unavailable' }),
    playWeave: async (_id, body) => { world.record(body); return play(body); },
    getWeavePlay: async (_id, playId) => { const p = plays.get(playId); return p ? { ok: true, play: p } : { ok: false, error: 'not-found' }; },
    getWeavePlayAssumptions: async () => FAKE_ASSUMPTIONS,
    putWeavePlayAssumptions: async () => ({ ok: true }),
  };
  return { client, requests, plays };
}

function outputsFor(end: string, over?: Readonly<Record<string, unknown>>): PlayResult['outputs'] {
  const tone = typeof over?.tone === 'string' ? over.tone : 'formal';
  return end === 'publish'
    ? [
      { kind: 'message', node: 'publish', contract: 'notify.channel@1', title: '채널 글', body: `릴리스 노트 (${tone})` },
      { kind: 'web', node: 'publish', title: '미리보기', body: `<h1>Release notes</h1><p>${tone}</p>` },
      { kind: 'terminal', node: 'draft', title: '초안 로그', body: '$ draft --tone ' + tone + '\nok' },
    ]
    : [{ kind: 'json', node: 'escalate', title: '사람 확인 요청', body: JSON.stringify({ ask: 'review failed' }) }];
}
