/// <reference types="bun-types" />
// HOT-FILE-SPLIT-ELANSTAGE-TEST — the shared stage harness of the ElanStage.*.test.tsx files: the test's own literal
// policy, the demo real4 run (170 organ-event@1 lines), a fake daemon whose long-polls the test releases page by page, and
// the tile finders. Each feature test file imports this; this file imports no test file (no cycle).
import { afterAll, beforeAll } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactTestInstance } from 'react-test-renderer';
import type { DaemonClient } from '@/lib/daemon-client';
import type { StagePolicy } from '../../../../../src/work-canvas/elan-stage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The tile's decision card shares the page's open-decisions poll (hitl-store), which listens for the page coming back to
// the front — a visible page with no events is all it needs here (no `window`: the stage keeps its no-DOM paths).
// Each test file of the stage calls this once: the page is there for its tests and gone after them. Left behind, it broke ChatLayout.test.tsx in the same
// run (sonner writes its style into any `document` it sees): 130 red tests that no change had caused (1 January, #66128 #66199 #66217).
export function onAVisiblePage(): void {
  let before: PropertyDescriptor | undefined;
  beforeAll(() => {
    before = Object.getOwnPropertyDescriptor(globalThis, 'document');
    if (!before) Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: { hidden: false, addEventListener: () => {}, removeEventListener: () => {} } });
  });
  afterAll(() => { if (!before) Reflect.deleteProperty(globalThis, 'document'); });
}

export const POLICY: StagePolicy = {
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal policy (rule 11), not the YAML
  tiles: { membersMax: 6, focusKeys: 9, lastLineMax: 80, tickerMax: 4, progress: { start: 0.1, step: 0.2, cap: 0.9 } },
  bodies: { labels: { 'child-harness': 'Child harness', resident: 'In process' }, fromRoute: { acp: 'child-harness' }, captain: 'resident' },
  effects: {
    burstPerSecond: 8, keep: 64, staggerMs: 100, rippleRings: 3,
    // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — literal pulse sizes of the test
    pulse: { base: 2.5, perLog2: 0.7, minSize: 3, maxSize: 8 },
    durationsMs: { bloom: 1, join: 1, pulse: 1, fly: 1, ripple: 1, beam: 1, divide: 1, checks: 1, flash: 1, shelf: 1, autopsy: 1, collapse: 1, decision: 1, shake: 1, handoff: 1, question: 1, answer: 1, reject: 1, wait: 1, signal: 1 },
  },
  feed: { retryMs: 1000 },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal link numbers (rule 11)
  link: { sideMinWidthPx: 1200, sideWidthPct: 40, flashMs: 500, embedQuery: { embed: 'stage' } },
  colors: { fail: '#e95047', ask: '#e2412f', ok: '#1f9d6a', doctor: '#6b4bd0', down: '#7a8196', captainGlow: '#5b5bd6', fallback: '#3f4a6b' },
  nodeKinds: { kinds: ['llm', 'code', 'decision', 'verify', 'human', 'unit', 'autopsy'], toolKind: { judge: 'verify', 'llm-decision': 'decision', 'llm+tool': 'llm' } },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §8 — the test's own literal grammar (rule 11): every kind on
  grammar: {
    kinds: { goal: true, bloom: true, join: true, crown: true, fly: true, pulse: true, flash: true, ripple: true, ask: true, reply: true, checks: true, beam: true, divide: true, autopsy: true, shelf: true, done: true, collapse: true, decision: true, shake: true, handoff: true, question: true, answer: true, reject: true, wait: true, signal: true },
    petals: { fromScale: 0.5, staggerMs: 10 }, foldBack: { toScale: 0.5 }, shake: { px: 2 }, assignChipsMax: 4, decisionLabelMax: 50, summaryChipsMax: 5,
    interactions: { timelineMax: 5, wiresMax: 6, labelMax: 50, questionKinds: ['need', 'ask'], answerKinds: ['answer'], waitKinds: ['wait'] },
  },
};

export const LINES = readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'test', 'fixtures', 'organ-events', 'kd-real4.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { seq: number });

/** A daemon whose long-polls resolve only when the test releases the next answer. */
export function fakeDaemon() {
  const asked: string[] = [];
  const gates: Array<(v: unknown) => void> = [];
  const hold = (signal?: AbortSignal | null) => new Promise<unknown>((resolve, reject) => {
    gates.push(resolve);
    signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const client = {
    fetchJson: async (path: string, init?: RequestInit) => {
      asked.push(path);
      if (path === '/v1/work/stage-policy') return { policy: POLICY };
      if (path === '/v1/organs') return { organs: [], version: 0 };
      return hold(init?.signal);
    },
  } as unknown as DaemonClient;
  const release = async (value: unknown) => { await act(async () => { gates.shift()!(value); await new Promise((r) => setTimeout(r, 5)); }); };
  return { client, asked, release };
}

/** The DaemonContext value around a fake client. */
export const daemonOf = (client: DaemonClient) => ({ client, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setConfig: () => {}, setSessionId: () => {} });

export const page = (from: number, to: number, done = false) => ({
  organ: 'kd-event-prep', gen: 2, events: LINES.filter((l) => l.seq >= from && l.seq <= to), done, lastSeq: to,
});
export const tiles = (root: ReactTestInstance) => root.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-stage-tile'] !== undefined);
export const statusOf = (root: ReactTestInstance, id: string) => tiles(root).find((n) => n.props['data-elanous-stage-tile'] === id)?.props['data-status'];
/** The organs-list answer that opens the demo-event-prep organ (gen 2, first line seen). */
export const KD_OPEN = { organs: [{ organ: 'kd-event-prep', project: 'kd-event-prep', title: null, gen: 2, lastSeq: 1, lastAt: '2026-12-03T15:58:12.716Z', dissolved: false }], version: 1 };
