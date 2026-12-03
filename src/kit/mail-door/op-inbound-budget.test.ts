// COS-LOOP-V4 PR-3 — OP 앞 발신 예산: the shipped table · the senders' door · exception owners · the temporary guard · the lint.
// Expected = independent literals.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { exceptionOwner, guardVerdict, lintOpInboundBudget, opMailAllowed, OP_INBOUND_BUDGET_FILE, parseOpInboundBudget, readOpInboundBudget } from './op-inbound-budget.js';

const text = readFileSync(OP_INBOUND_BUDGET_FILE, 'utf8');
const budget = readOpInboundBudget()!;
const at = (iso: string) => Date.parse(iso);

test('the shipped table: seven senders at 0 a day · exceptions resource / judge for the COS-INBOX-GATE pair · guard to COS until 2026-12-09', () => {
  expect([...budget.senders].map(([k, v]) => `${k}:${v.perDay}:${v.exceptions ?? '-'}`)).toEqual(['LAND-GRAPH:0:-', 'SUPERVISOR-JOURNAL:0:-', 'ORCHESTRATOR:0:-', 'GRAPH-TRIGGER:0:loop-exception', 'RLA:0:hand-assign', 'GUARDIAN:0:resource', 'JUDGE-BUTLER:0:judge']);
  expect([budget.seat, budget.windowMs, budget.guard?.rerouteTo, budget.guard?.expires]).toEqual(['OP', 86_400_000, 'COS', '2026-12-09']);
});

test('senders ask the door: state to OP = no mail · to anyone else = as before · unknown sender or no table = as before', () => {
  expect(opMailAllowed('LAND-GRAPH', 'OP', budget)).toBe(false);
  expect(opMailAllowed('supervisor-journal', 'op', budget)).toBe(false);
  expect(opMailAllowed('GUARDIAN', 'OP', budget)).toBe(false);        // COS-INBOX-GATE: 수호자 상태도 원장로
  expect(opMailAllowed('JUDGE-BUTLER', 'OP', budget)).toBe(false);    // 판정 원장도 마찬가지
  expect(opMailAllowed('LAND-GRAPH', 'BRD', budget)).toBe(true);
  expect(opMailAllowed('GUARDIAN', 'TC', budget)).toBe(true);         // 다른 자리 앞은 그대로
  expect(opMailAllowed('HAND-01', 'OP', budget)).toBe(true);
  expect(opMailAllowed('LAND-GRAPH', 'OP', null)).toBe(true);
});

test('exceptions go to the routing table owner: RLA stall → DSP · GRAPH-TRIGGER loop exception → TC · GUARDIAN resource → GUARDIAN-자기 경로 · JUDGE-BUTLER judge → JUDGE-BUTLER · undeclared → the fallback', () => {
  expect(exceptionOwner('RLA', 'OP', budget)).toEqual({ to: 'DSP', kind: 'hand-assign' });
  expect(exceptionOwner('GRAPH-TRIGGER', 'OP', budget)).toEqual({ to: 'TC', kind: 'loop-exception' });
  expect(exceptionOwner('GUARDIAN', 'OP', budget).kind).toBe('resource');
  expect(exceptionOwner('JUDGE-BUTLER', 'OP', budget).kind).toBe('judge');
  expect(exceptionOwner('LAND-GRAPH', 'OP', budget)).toEqual({ to: 'OP', kind: null });
});

test('guard: over budget → COS · first-class passes · unbudgeted passes · count unknown passes · after expiry off', () => {
  const now = at('2026-12-05T00:00:00Z');
  const v = (from: string, sent: number | null, first = false, ms = now) => { const r = guardVerdict(budget, { from, to: 'OP' }, sent, first, ms); return r.action === 'reroute' ? `reroute:${r.to}` : `pass:${r.why}`; };
  expect(v('LAND-GRAPH', 0)).toBe('reroute:COS');
  expect(v('LAND-GRAPH', 0, true)).toBe('pass:first-class');
  expect(v('HAND-01', 50)).toBe('pass:unbudgeted sender');
  expect(v('RLA', null)).toBe('pass:count unknown');
  expect(v('RLA', 3, false, at('2026-12-10T00:00:00Z'))).toBe('pass:guard off / expired');
  expect(guardVerdict(budget, { from: 'LAND-GRAPH', to: 'BRD' }, 9, false, now).action).toBe('pass');
});

test('lint: clean today · expired guard = error · unknown exceptions kind = error · refused table = error', () => {
  const kinds = new Set(['loop-exception', 'hand-assign', 'resource', 'judge']);
  expect(lintOpInboundBudget(text, at('2026-12-05T00:00:00Z'), kinds)).toEqual([]);
  expect(lintOpInboundBudget(text, at('2026-12-10T00:00:00Z'), kinds).map(f => `${f.level}:${f.code}`)).toEqual(['error:op-budget-guard-expired']);
  expect(lintOpInboundBudget(text, at('2026-12-05T00:00:00Z'), new Set(['hand-assign'])).map(f => `${f.level}:${f.code}`)).toEqual([
    'error:op-budget-unknown-kind',
    'error:op-budget-unknown-kind',
    'error:op-budget-unknown-kind',
  ]);
  expect(lintOpInboundBudget('version: 2', 0, null).map(f => f.code)).toEqual(['op-budget-refused', 'op-budget-refused', 'op-budget-refused']);
  expect(parseOpInboundBudget('version: 1\nseat: OP\nwindow_h: 24\nsenders: { X: { per_day: -1 } }').errors).toEqual(['senders.X.per_day: an integer ≥ 0']);
});
