import { describe, expect, test } from 'bun:test';
import { validGoalWait } from './run-goal-loop.js';

describe('blocked/waiting goal validation', () => {
  for (const status of ['blocked', 'waiting']) {
    test(`${status} needs two attempts and a next check`, () => {
      expect(validGoalWait({ status, attempts: 1, nextCheck: 'tomorrow' })).toBe(false);
      expect(validGoalWait({ status, attempts: 2.5, nextCheck: 'tomorrow' })).toBe(false);
      expect(validGoalWait({ status, attempts: '2', nextCheck: 'tomorrow' })).toBe(false);
      expect(validGoalWait({ status, attempts: 2, nextCheck: 123 })).toBe(false);
      expect(validGoalWait({ status, attempts: 2 })).toBe(false);
      expect(validGoalWait({ status, attempts: 2, nextCheck: '  ' })).toBe(false);
      expect(validGoalWait({ status, attempts: 2, nextCheck: 'tomorrow' })).toBe(true);
    });
  }
  test('complete is unchanged', () => expect(validGoalWait({ status: 'complete' })).toBe(true));
});
