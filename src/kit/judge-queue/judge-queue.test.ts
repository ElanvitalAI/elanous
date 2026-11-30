// JUD-LOOP-SIGN — the judge queue kit: lanes, wake ⊕ readback ⊕ next seat ⊕ L0, KPI, policy loader, green-triage freshness.
// Expectations are independent literals (rule 11).
import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyQueueLedger, freshButlerQueue, laneOf, queueReasonFor, loadJudgeQueuePolicy, planJudgeQueue, wakeBody, type JudgeQueuePolicy } from './index.js';

const policy: JudgeQueuePolicy = { readbackMin: 15, rota: ['J-A', 'J-B', 'J-C'], wakeFor: ['security-4', 'hold'], wakeKind: 'request', escalateTo: 'L0', triageFreshMin: 30, error: null };
const at = (min: number) => new Date(Date.parse('2026-11-29T02:00:00.000Z') + min * 60_000);

test('lanes: signable → butler · security-4/hold/veto → jud · missing/sign-refused → evidence', () => {
  expect([laneOf('signable'), laneOf('security-4'), laneOf('hold'), laneOf('veto'), laneOf('missing'), laneOf('sign-refused')])
    .toEqual(['butler', 'jud', 'jud', 'jud', 'evidence', 'evidence']);
});

test('a security-4 cell is woken at the first seat · not started in 15 min → the next seat · rota spent → one L0 card', () => {
  const q = [{ cell: 'SEC', reason: 'security-4' as const, why: 'remote-exec' }];
  const cells = new Map([['SEC', { updatedAt: '2026-11-29T01:00:00.000Z', updatedBy: 'TC' }]]);
  const p0 = planJudgeQueue(q, emptyQueueLedger(), cells, policy, at(0));
  expect(p0.actions.map(a => [a.kind, a.kind === 'wake' ? a.seat : a.to, a.key])).toEqual([['wake', 'J-A', 'jud-wake:SEC:0']]);
  const p1 = planJudgeQueue(q, p0.ledger, cells, policy, at(14));
  expect(p1.actions).toEqual([]);
  const p2 = planJudgeQueue(q, p1.ledger, cells, policy, at(15));
  expect(p2.actions.map(a => [a.kind, a.kind === 'wake' ? a.seat : a.to, a.key])).toEqual([['wake', 'J-B', 'jud-wake:SEC:1']]);
  const p3 = planJudgeQueue(q, p2.ledger, cells, policy, at(30));
  expect(p3.actions.map(a => [a.kind === 'wake' ? a.seat : a.to])).toEqual([['J-C']]);
  const p4 = planJudgeQueue(q, p3.ledger, cells, policy, at(45));
  expect(p4.actions.map(a => [a.kind, a.kind === 'escalate' ? a.to : '', a.key])).toEqual([['escalate', 'L0', 'jud-wake:SEC:escalate']]);
  const p5 = planJudgeQueue(q, p4.ledger, cells, policy, at(120));
  expect(p5.actions).toEqual([]);
  expect(p5.kpi.humanWaitMaxMin).toBe(120);
});

test('the woken seat updating the cell after the wake = started · no further wake · another seat updating does not count', () => {
  const q = [{ cell: 'SEC', reason: 'security-4' as const, why: 'x' }];
  const p0 = planJudgeQueue(q, emptyQueueLedger(), new Map(), policy, at(0));
  const other = planJudgeQueue(q, p0.ledger, new Map([['SEC', { updatedAt: at(5).toISOString(), updatedBy: 'OP' }]]), policy, at(16));
  expect(other.actions.map(a => a.kind === 'wake' ? a.seat : '')).toEqual(['J-B']);
  const mine = planJudgeQueue(q, p0.ledger, new Map([['SEC', { updatedAt: at(5).toISOString(), updatedBy: 'J-A/sub' }]]), policy, at(16));
  expect(mine.actions).toEqual([]);
  expect(mine.kpi.started).toBe(1);
});

test('an earlier security-4 card to the first seat counts as wake #0 (no second mail to the same seat)', () => {
  const q = [{ cell: 'SEC', reason: 'security-4' as const, why: 'x' }];
  const p = planJudgeQueue(q, emptyQueueLedger(), new Map(), policy, at(0), { SEC: { seat: 'J-A', at: at(-600).toISOString() } });
  expect(p.actions.map(a => [a.kind, a.kind === 'wake' ? a.seat : ''])).toEqual([['wake', 'J-B']]);
});

test('veto and evidence cells are queued but never woken · butler cells count in the KPI', () => {
  const q = [
    { cell: 'V', reason: 'veto' as const, why: 'veto stands' },
    { cell: 'E', reason: 'missing' as const, why: 'E4 cell' },
    { cell: 'B', reason: 'signable' as const, why: 'ok' },
    { cell: 'H', reason: 'hold' as const, why: 'HOLD' },
  ];
  const p0 = planJudgeQueue(q, emptyQueueLedger(), new Map(), policy, at(0));
  expect(p0.actions.map(a => a.cell)).toEqual(['H']);
  const p1 = planJudgeQueue(q, p0.ledger, new Map(), policy, at(20));
  expect([p1.kpi.size, p1.kpi.butler, p1.kpi.jud, p1.kpi.evidence, p1.kpi.judgeQueueMedianWaitMin]).toEqual([4, 1, 2, 1, 20]);
});

test('a cell that left the queue drops its ledger rows (its wait age restarts if it comes back)', () => {
  const q = [{ cell: 'SEC', reason: 'security-4' as const, why: 'x' }];
  const p0 = planJudgeQueue(q, emptyQueueLedger(), new Map(), policy, at(0));
  const gone = planJudgeQueue([], p0.ledger, new Map(), policy, at(5));
  expect(gone.ledger).toEqual({ since: {}, wake: {} });
});

test('wake mail names the seat, the cell, the readback and the order', () => {
  expect(wakeBody({ kind: 'wake', cell: 'SEC', seat: 'J-B', attempt: 1, key: 'k', why: 'remote-exec' }, policy))
    .toBe('[판정 집사 → J-B · 판정 요청 2/3] SEC: remote-exec — 15분 안에 이 칸을 갱신(판정 착수)하지 않으면 다음 판정 자리로 넘긴다');
});

test('policy loader: the repo YAML reads · a missing rota = no wakes with the reason', () => {
  const live = loadJudgeQueuePolicy();
  expect(live.error).toBeNull();
  expect(live.readbackMin).toBe(15);
  expect(live.wakeFor).toEqual([]); // JUD-LOOP-STANDARDS: no judge tab is woken (judge-standards.yaml)
  const dir = mkdtempSync(join(tmpdir(), 'jq-'));
  writeFileSync(join(dir, 'p.yaml'), 'readback_min: 15\ntriage_fresh_min: 30\nrota: []\n');
  const bad = loadJudgeQueuePolicy(join(dir, 'p.yaml'));
  expect(bad.rota).toEqual([]);
  expect(bad.error).toContain('non-empty rota');
  expect(loadJudgeQueuePolicy(join(dir, 'none.yaml')).error).toContain('unreadable');
});

test('green-triage freshness: absent → silent · stale → note · fresh → rows with lanes from the reason', () => {
  expect(freshButlerQueue(null, at(0), policy)).toEqual({ snapshot: null, note: null });
  expect(freshButlerQueue({ at: at(0).toISOString() }, at(0), policy).note).toContain('older butler build');
  expect(freshButlerQueue({ at: at(0).toISOString(), queue: [] }, at(31), policy).note).toBe('judge butler queue stale (31 min > 30) — lanes not applied');
  const f = freshButlerQueue({ at: at(0).toISOString(), queue: [{ cell: 'A', lane: 'butler', reason: 'missing', why: 'w' }, { cell: 'B', reason: 'bogus' }] }, at(1), policy);
  expect(f.snapshot?.rows).toEqual([{ cell: 'A', lane: 'evidence', reason: 'missing', why: 'w' }]);
});

test('reason from the verdict kind and state: missing · security-4 first, then veto · HOLD · refused · signable', () => {
  const f = { vetoed: false, held: false, refused: false };
  expect([queueReasonFor('missing', { ...f, vetoed: true }), queueReasonFor('security', { ...f, held: true }), queueReasonFor('sign', { ...f, vetoed: true, held: true }),
    queueReasonFor('sign', { ...f, held: true, refused: true }), queueReasonFor('sign', { ...f, refused: true }), queueReasonFor('sign', f)])
    .toEqual(['missing', 'security-4', 'veto', 'hold', 'sign-refused', 'signable']);
});
