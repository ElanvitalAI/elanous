import { expect, test } from 'bun:test';
import { computerUseExecutionGate, EXECUTION_GATE_CLOSED_REASON } from './computer-use-execution-gate.js';

const writable = { canWrite: () => true };

test('execution modes open only with a writable ledger, a supervisor and an input engine', () => {
  expect(computerUseExecutionGate({ ledger: writable, supervisor: {}, inputEngine: {} })).toEqual({ open: true });
  for (const parts of [
    {}, { supervisor: {}, inputEngine: {} }, { ledger: writable, inputEngine: {} }, { ledger: writable, supervisor: {} },
    { ledger: { canWrite: () => false }, supervisor: {}, inputEngine: {} },
    { ledger: { canWrite: (): boolean => { throw new Error('io'); } }, supervisor: {}, inputEngine: {} },
  ]) {
    const verdict = computerUseExecutionGate(parts);
    expect(verdict.open).toBe(false);
    expect(!verdict.open && verdict.reason.startsWith(EXECUTION_GATE_CLOSED_REASON)).toBe(true);
  }
});
