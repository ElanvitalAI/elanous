// SEAT-TURN-FULL-BUDGET — a seat turn never takes a sentence-shaped budget. Independent literals.
import { expect, test } from 'bun:test';
import { abortEndKind, decideTurnBudget, seatFromEnv } from './turn-budget.js';

const member = { factShaped: true, seatTurn: false, armGoalLoop: false, researchAgent: false, goalLoopResearch: false, quickRoute: true,
  factMaxToolTurns: 6, researchMaxToolTurns: 20 };

test('member fact question keeps 6 rounds, the instruction and the quick allowlist', () => {
  expect(decideTurnBudget(member)).toEqual({ factQuestion: true, narrowTools: true, maxToolTurns: 6 }); // 출처: #23034 FACT1 member fact budget
});
test('seat turn: no fact budget, no allowlist, safety cap 400', () => {
  expect(decideTurnBudget({ ...member, seatTurn: true })).toEqual({ factQuestion: false, narrowTools: false, maxToolTurns: 400 }); // 출처: #40092 seat safety cap (grok-cli 400)
});
test('explicit budget wins; member non-fact turn keeps the family default', () => {
  expect(decideTurnBudget({ ...member, seatTurn: true, explicitMaxToolTurns: 40 }).maxToolTurns).toBe(40);
  expect(decideTurnBudget({ ...member, factShaped: false, quickRoute: false })).toEqual({ factQuestion: false, narrowTools: false });
});
test('seatFromEnv: COORD_ID then ELANOUS_TRACK; garbage → null', () => {
  expect(seatFromEnv({ COORD_ID: 'op' })).toBe('OP');
  expect(seatFromEnv({ ELANOUS_TRACK: 'TC-H-1' })).toBe('TC-H-1');
  expect(seatFromEnv({ COORD_ID: '../x' })).toBeNull();
  expect(seatFromEnv({})).toBeNull();
});

// ACP-ABORT-HONOR — a budget abort reads «timeout», every other abort «aborted».
test('abortEndKind: AbortSignal.timeout and stream timeouts are a timeout; a plain abort is aborted', () => {
  const budget = AbortSignal.timeout(1);
  return new Promise<void>((resolve) => budget.addEventListener('abort', () => {
    expect(abortEndKind(budget.reason)).toBe('timeout');
    const plain = new AbortController(); plain.abort();
    expect(abortEndKind(plain.signal.reason)).toBe('aborted');
    expect(abortEndKind(Object.assign(new Error('stream total timeout after 5ms'), { name: 'StreamTotalTimeoutError' }))).toBe('timeout');
    expect(abortEndKind(Object.assign(new Error('stream idle timeout after 5ms'), { name: 'StreamIdleTimeoutError' }))).toBe('timeout');
    expect(abortEndKind('user pressed Esc')).toBe('aborted');
    expect(abortEndKind(undefined)).toBe('aborted');
    expect(abortEndKind(null)).toBe('aborted');
    resolve();
  }, { once: true }));
});
