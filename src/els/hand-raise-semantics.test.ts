// HAND-RAISE-SEMANTICS (대표 11-30 16:3x «els 내에 온통 손을 들고 있는 표시가 보이는데 OP 는 인지를 제대로 못 하나요?»).
// ✋ = a person (대표 · OP) must act. A seat waiting on another seat / DSP / the guardian reads ⏳ with whom it waits on. The
// expectations are literals (independent of the product table); the 16:39 board is replayed as data.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { blockKindOf, DEFAULT_SEAT_MARKS_POLICY, needsPerson, SEAT_MARKS_POLICY_FILE, seatMarks, seatMarksPolicyFrom } from './seat-marks.js';
import { blockedSeatsLine, blockedSeatsSummary } from './seat-status.js';

const NOW = Date.parse('2026-11-30T07:39:00.000Z');
const ONE_MINUTE_MS = 60_000;

test('DEPENDENCY_WAIT the seat reported reads ⏳ with the ✋ holder, not ✋ (seed 1)', () => {
  const marks = seatMarks({ word: 'idle', seatState: 'BLOCKED', seatReason: 'DEPENDENCY_WAIT', seatSource: 'reported', handRung: 'GUARDIAN' });
  expect(marks.attention).toBe('⏳');
  expect(marks.needsPerson).toBe(false);
  expect(marks.waitingOn).toBe('GUARDIAN');
  expect(seatMarks({ word: 'idle', seatState: 'BLOCKED', seatReason: 'DEPENDENCY_WAIT', seatSource: 'reported' }).waitingOn).toBe('DEPENDENCY_WAIT');
});

test('plan-limit (the TUI auto-continue cap) is DSP\'s · any other HUMAN_DECISION is a person (seed 3)', () => {
  expect(blockKindOf({ seatState: 'BLOCKED', seatReason: 'HUMAN_DECISION', seatSource: 'reported', seatDetail: 'plan-limit' })).toEqual({ kind: 'wait', on: 'DSP' });
  expect(blockKindOf({ seatState: 'BLOCKED', seatReason: 'HUMAN_DECISION', seatSource: 'reported', seatDetail: 'seat-cap-limit' })).toEqual({ kind: 'wait', on: 'DSP' });
  expect(needsPerson('BLOCKED', 'HUMAN_DECISION', 'reported', 'plan-blocked')).toBe(true);
  expect(seatMarks({ word: 'idle', seatState: 'BLOCKED', seatReason: 'HUMAN_DECISION', seatSource: 'reported', seatDetail: 'plan-limit' }).attention).toBe('⏳');
});

test('OWNER_UNKNOWN / NO_WORK are the dispatcher\'s call → ⏳ DSP (seed 4)', () => {
  expect(blockKindOf({ seatState: 'BLOCKED', seatReason: 'OWNER_UNKNOWN', seatSource: 'reported' })).toEqual({ kind: 'wait', on: 'DSP' });
  expect(blockKindOf({ seatState: 'BLOCKED', seatReason: 'NO_WORK', seatSource: 'reported' })).toEqual({ kind: 'wait', on: 'DSP' });
});

test('a ✋ the ladder carried to OP / CEO reads ✋ whatever the code · approval prompts read ✋', () => {
  expect(needsPerson('BLOCKED', 'DEPENDENCY_WAIT', 'reported', undefined, 'OP')).toBe(true);
  expect(needsPerson('BLOCKED', 'HUMAN_DECISION', 'reported', 'plan-limit', 'CEO')).toBe(true);
  expect(needsPerson('WAITING_APPROVAL', 'APPROVAL_PENDING')).toBe(true);
  expect(needsPerson('BLOCKED', 'APPROVAL_PENDING', 'reported')).toBe(true);
  expect(needsPerson('IDLE', undefined)).toBe(false);
});

test('graphs/policies/seat-marks.yaml says what the built-in table says (the file is the source; the table is the fallback)', () => {
  const fromFile = seatMarksPolicyFrom(parseYaml(readFileSync(SEAT_MARKS_POLICY_FILE, 'utf8')));
  expect([...fromFile.personReasons].sort()).toEqual(['APPROVAL_PENDING', 'HUMAN_DECISION', 'TOOL_DENIED']);
  expect(Object.fromEntries(fromFile.policyDetails)).toEqual({ 'plan-limit': 'DSP', 'seat-cap-limit': 'DSP' });
  expect(Object.fromEntries(fromFile.waitReasons)).toEqual({ DEPENDENCY_WAIT: 'ledger', PROVIDER_ERROR: 'GUARDIAN', OWNER_UNKNOWN: 'DSP', NO_WORK: 'DSP' });
  expect([...fromFile.personRungs].sort()).toEqual(['CEO', 'CLAUDE-OP', 'DIRECTOR', 'OP']);
  expect([...DEFAULT_SEAT_MARKS_POLICY.personRungs].sort()).toEqual([...fromFile.personRungs].sort());
  expect(Object.fromEntries(DEFAULT_SEAT_MARKS_POLICY.policyDetails)).toEqual(Object.fromEntries(fromFile.policyDetails));
  // A broken key keeps its built-in value.
  expect([...seatMarksPolicyFrom({ person_reasons: ['NOT_A_CODE'] }).personReasons].sort()).toEqual(['APPROVAL_PENDING', 'HUMAN_DECISION', 'TOOL_DENIED']);
});

test('the 16:39 board: 11 BLOCKED seats → «✋ 사람 0» and every wait names its owner (seed 1 · 3 · 4 · OP line ④)', () => {
  const pane = (seat: string, reason: string, ageMin: number, detail?: string) => ({ seat,
    status: { state: 'BLOCKED', reason, ...(detail ? { detail } : {}), since: NOW - ageMin * ONE_MINUTE_MS, source: 'reported' } });
  const panes = [
    ...['HAND-18', 'HAND-19', 'HAND-20', 'HAND-21', 'HAND-25', 'HAND-27', 'HAND-28'].map((s, i) => pane(s, 'DEPENDENCY_WAIT', 1 + i)),
    pane('HAND-29', 'OWNER_UNKNOWN', 13), pane('HAND-30', 'OWNER_UNKNOWN', 7),
    pane('HAND-05', 'HUMAN_DECISION', 9, 'plan-limit'), pane('HAND-06', 'HUMAN_DECISION', 8, 'plan-limit'),
    { seat: 'OP', status: { state: 'WORKING', since: NOW - ONE_MINUTE_MS, source: 'reported' } },
  ];
  const rung: Record<string, string> = { 'HAND-18': 'GUARDIAN', 'HAND-19': 'GUARDIAN', 'HAND-20': 'TC', 'HAND-21': 'TC', 'HAND-25': 'GUARDIAN', 'HAND-27': 'GUARDIAN', 'HAND-28': 'GUARDIAN' };
  const line = blockedSeatsLine(blockedSeatsSummary(panes, NOW, (seat) => rung[seat]));
  expect(line).toBe('⏸ 막힌 자리 11 — ✋ 사람 0 · ⏳ 대기 11 (GUARDIAN 5 · DSP 4 · TC 2) · 최장 HAND-29 13m');
  // The ladder carries one to OP: it becomes the one ✋ (the same count as the ledger's OP level).
  const atOp = blockedSeatsLine(blockedSeatsSummary(panes, NOW, (seat) => (seat === 'HAND-20' ? 'OP' : rung[seat])));
  expect(atOp).toBe('⏸ 막힌 자리 11 — ✋ 사람 1 (HAND-20) · ⏳ 대기 10 (GUARDIAN 5 · DSP 4 · TC 1) · 최장 HAND-29 13m');
  expect(blockedSeatsLine(blockedSeatsSummary([], NOW))).toBe('⏸ 막힌 자리 0');
});
