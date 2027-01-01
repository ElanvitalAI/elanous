import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrInfo } from './land-graph.js';
import { churnVictims, landOrder as rank, loadLandPolicy, parseLandPolicy, pinOrder, policyOrder, trainOrderOf } from './lane-order.js';
import { landOrder, orderBasis, type LedgerRow } from './land-graph.js';
import { agentLandDeps } from '../loop-agent/v3/land-graph-kind.js';

const stewardDeps = (d: Parameters<typeof agentLandDeps>[0], level: 'live' | 'shadow', capture: () => void, pack: Parameters<typeof agentLandDeps>[4]) => agentLandDeps(d, level, 'LAND-STEWARD', capture, pack);

const pr = (n: number, files: string[]): PrInfo => ({ number: n, head: `h${n}`, base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'UX', files, headRef: `b${n}`, createdAt: '2026-11-27T05:00:00Z' });

test('the lane-order module owns ranking and the land graph exposes the same function', () => {
  expect(rank).toBe(landOrder);
  expect(rank([pr(8, ['a']), pr(2, ['b'])], [], 0).map(p => p.number)).toEqual([8, 2]);
});

test('churn order counts repeated refusal decisions once and sees current-head decisions', () => {
  const now = Date.parse('2026-11-27T10:00:00Z');
  const old: LedgerRow = { at: '2026-11-27T09:30:00Z', mode: 'live', pr: 1, head: 'old', event: 'decision', action: 'refuse', cls: 'merge-conflict', why: 'conflict' };
  expect([...churnVictims([pr(1, ['a'])], [old, { ...old }], now)]).toEqual([[1, 1]]);
  expect([...churnVictims([pr(1, ['a'])], [old, { ...old, head: 'h1', action: 'skip' }], now)]).toEqual([]);
});

describe('land-steward policy pack — lane order', () => {
  test('the shipped pack parses (mode train · its train keys · no pins)', () => {
    const p = loadLandPolicy()!;
    expect([p.laneOrder.mode, p.laneOrder.pins, p.laneOrder.train?.keys, p.laneOrder.train?.priority?.source]).toEqual(['train', [], ['priority', 'ready', 'wait', 'unblocks', 'churn'], '\\u{1F451}|\\bP0\\b|crown']);
  });
  test('train keys are the order (CODE-BODY-TO-KIND): crown first, then oldest · a YAML key change alone reorders', () => {
    const prs = [{ ...pr(301, ['a']), createdAt: '2026-11-27T03:00:00Z' }, { ...pr(302, ['b']), createdAt: '2026-11-27T01:00:00Z' }, { ...pr(303, ['c']), title: 'P0 fix', createdAt: '2026-11-27T04:00:00Z' }];
    const now = Date.parse('2026-11-27T10:00:00Z');
    expect(trainOrderOf(loadLandPolicy()!.laneOrder.train!)(prs, [], now).map(x => x.number)).toEqual([303, 301, 302]);
    const byAge = parseLandPolicy('lane_order:\n  mode: train\n  train: { keys: [age] }\n')!;
    expect(policyOrder(byAge)(prs, [], now).map(x => x.number)).toEqual([302, 301, 303]);
  });
  test('the PR number is not an order key — a pack naming it is refused (LAND-ORDER-NO-PR-NUMBER 12-01)', () => {
    expect(parseLandPolicy('lane_order:\n  mode: train\n  train: { keys: [number] }\n')!.laneOrder.train).toBeUndefined();
    expect(parseLandPolicy('lane_order:\n  mode: train\n  train: { keys: [wait, number] }\n')!.laneOrder.train).toBeUndefined();
  });
  test('pins re-sequence their PRs inside the slots they hold; other PRs keep their place', () => {
    const p = parseLandPolicy('lane_order:\n  mode: pr-number\n  pins:\n    - { file: src/a.ts, prs: [103, 101] }\n')!;
    const prs = [pr(101, ['src/a.ts']), pr(102, ['src/b.ts']), pr(103, ['src/a.ts'])];
    expect(policyOrder(p)(prs, [], Date.parse('2026-11-27T10:00:00Z')).map(x => x.number)).toEqual([103, 102, 101]);
  });
  test('a PR pinned twice is pinned once — the order stays a permutation (Terra #40444 must-1)', () => {
    const p = parseLandPolicy('lane_order:\n  mode: pr-number\n  pins:\n    - { file: src/a.ts, prs: [3, 3, 1] }\n')!;
    expect(p.laneOrder.pins).toEqual([{ file: 'src/a.ts', prs: [3, 1] }]);
    const prs = [pr(1, ['src/a.ts']), pr(2, ['src/a.ts']), pr(3, ['src/a.ts'])];
    const out = policyOrder(p)(prs, [], Date.parse('2026-11-27T10:00:00Z')).map(x => x.number);
    expect([...out].sort()).toEqual([1, 2, 3]);
    expect(out).toEqual([3, 2, 1]);
  });
  test('missing file · bad YAML · unknown mode · malformed pin → null or dropped', () => {
    expect(loadLandPolicy(join(mkdtempSync(join(tmpdir(), 'lp-')), 'none.yaml'))).toBeNull();
    expect(parseLandPolicy('lane_order: [')).toBeNull();
    expect(parseLandPolicy('lane_order:\n  mode: random\n')).toBeNull();
    expect(parseLandPolicy('lane_order:\n  mode: train\n  pins:\n    - { file: x, prs: [1] }\n    - { prs: [1, 2] }\n')).toEqual({ laneOrder: { mode: 'train', pins: [] } });
  });
  test('a land run (CLI · steward shadow/off) is reordered ONLY by explicit pins — no pins → null → the body order exactly (Terra #40447 must-fix 1)', () => {
    expect(pinOrder(null)).toBeNull();
    expect(pinOrder(parseLandPolicy('lane_order:\n  mode: train\n  pins: []\n'))).toBeNull();
    expect(pinOrder(loadLandPolicy())).toBeNull();
    const prs = [pr(201, ['src/a.ts']), pr(202, ['src/b.ts']), pr(203, ['src/a.ts'])];
    const now = Date.parse('2026-11-27T10:00:00Z');
    const pinned = pinOrder(parseLandPolicy('lane_order:\n  mode: train\n  pins:\n    - { file: src/a.ts, prs: [203, 201] }\n'))!;
    expect(pinned(prs, [], now).map(x => x.number)).toEqual([203, 202, 201]);
    expect(landOrder(prs, [], now).map(x => x.number)).toEqual([201, 202, 203]);
  });
  test('steward live uses the pack order; no pack → the body order; shadow leaves the deps as given', () => {
    const base = { order: undefined } as unknown as Parameters<typeof stewardDeps>[0];
    const pack = parseLandPolicy('lane_order:\n  mode: pr-number\n')!;
    expect(typeof stewardDeps(base, 'live', () => {}, pack).order).toBe('function');
    expect(typeof stewardDeps(base, 'live', () => {}, null).order).toBe('function');
    expect(stewardDeps(base, 'shadow', () => {}, pack).order).toBeUndefined();
  });
});

// LAND-ORDER-NO-PR-NUMBER (12-01 14:2x): synthetic slot race — #41278 GREEN lost two 2-slot ticks to lower PR numbers.
describe('land order without the PR number — priority · ready · wait since ready · unblocks', () => {
  const NOW = Date.parse('2026-12-01T14:00:00Z');
  const ready = (n: number, at: string, why?: string): LedgerRow => (why
    ? { at, pr: n, head: `h${n}`, mode: 'live', event: 'decision', action: 'wait', why }
    : { at, pr: n, head: `h${n}`, mode: 'live', event: 'decision', action: 'land', why: 'same-head receipt' });
  const order = (prs: PrInfo[], rows: LedgerRow[]) => trainOrderOf(loadLandPolicy()!.laneOrder.train!)(prs, rows, NOW).map(x => x.number);

  test('a higher-numbered P0 PR goes before lower-numbered plain PRs that waited longer', () => {
    const prs = [pr(41101, ['a']), pr(41102, ['b']), { ...pr(41278, ['c']), title: 'fix(land): P0 slot order' }];
    const rows = [ready(41101, '2026-12-01T12:00:00Z'), ready(41102, '2026-12-01T12:10:00Z'), ready(41278, '2026-12-01T13:50:00Z')];
    expect(order(prs, rows)).toEqual([41278, 41101, 41102]);
  });
  test('a crown label is priority too', () => {
    const prs = [pr(41101, ['a']), { ...pr(41278, ['c']), labels: ['\u{1F451}'] }];
    expect(order(prs, [ready(41101, '2026-12-01T12:00:00Z'), ready(41278, '2026-12-01T13:50:00Z')])).toEqual([41278, 41101]);
  });
  test('same grade: the head ready the longest goes first — a «slots 2 full» wait counts as ready, createdAt does not', () => {
    const prs = [{ ...pr(41120, ['a']), createdAt: '2026-11-20T00:00:00Z' }, { ...pr(41278, ['b']), createdAt: '2026-12-01T13:00:00Z' }];
    const rows = [ready(41120, '2026-12-01T13:54:00Z'), ready(41278, '2026-12-01T13:32:00Z', 'slots 2 full')];
    expect(order(prs, rows)).toEqual([41278, 41120]);
  });
  test('a ready head goes before a not-ready one; a ready row of an older head or an unrelated wait does not count', () => {
    const prs = [pr(41001, ['a']), pr(41278, ['b'])];
    const rows: LedgerRow[] = [{ at: '2026-12-01T10:00:00Z', pr: 41001, head: 'old', mode: 'live', event: 'decision', action: 'land', why: 'x' },
      ready(41001, '2026-12-01T10:05:00Z', 'retargeted feat → main (base merged)'), ready(41278, '2026-12-01T13:59:00Z')];
    expect(order(prs, rows)).toEqual([41278, 41001]);
  });
  test('same wait: the PR other PRs wait on goes first («after: #N» · stacked branch)', () => {
    const prs = [pr(41001, ['a']), pr(41278, ['b']), { ...pr(41300, ['c']), body: 'after: #41278' }, { ...pr(41301, ['d']), base: 'b41278' }];
    expect(order(prs, [ready(41001, '2026-12-01T13:00:00Z'), ready(41278, '2026-12-01T13:00:00Z')])).toEqual([41278, 41001, 41300, 41301]);
  });
  test('the number has zero effect: equal keys keep the input order whichever number is lower', () => {
    const rows = [ready(41001, '2026-12-01T13:00:00Z'), ready(41278, '2026-12-01T13:00:00Z')];
    expect(order([pr(41278, ['a']), pr(41001, ['b'])], rows)).toEqual([41278, 41001]);
    expect(order([pr(41001, ['b']), pr(41278, ['a'])], rows)).toEqual([41001, 41278]);
    expect(landOrder([pr(41278, ['a']), pr(41001, ['b'])], rows, NOW).map(x => x.number)).toEqual([41278, 41001]);
  });
  test('the body order (no pack) breaks ties by wait since ready, not by number', () => {
    const prs = [pr(41001, ['a']), pr(41278, ['b']), pr(41500, ['c'])];
    const rows = [ready(41001, '2026-12-01T13:50:00Z'), ready(41278, '2026-12-01T13:32:00Z', 'slots 2 full')];
    expect(landOrder(prs, rows, NOW).map(x => x.number)).toEqual([41278, 41001, 41500]);
  });
  test('the tick report carries «order basis» — top 3 with each key value', () => {
    const prs = [{ ...pr(41278, ['c']), title: 'P0 fix' }, pr(41101, ['a']), pr(41102, ['b']), pr(41103, ['d'])];
    const rows = [ready(41278, '2026-12-01T13:50:00Z'), ready(41101, '2026-12-01T12:00:00Z')];
    expect(orderBasis(prs, rows, NOW, /\bP0\b/iu)).toBe('order basis: #41278 p0=1 ready=1 wait=10m unblocks=0 churn=0 · #41101 p0=0 ready=1 wait=120m unblocks=0 churn=0 · #41102 p0=0 ready=0 wait=- unblocks=0 churn=0');
    expect(orderBasis([], [], NOW)).toBe('order basis: no open PR');
  });
});
