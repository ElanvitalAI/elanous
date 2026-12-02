import { describe, expect, test } from 'bun:test';
import { dormantGuardianAction as decide, dormantGuardianRunId, shouldRouteToDormantGuardian, DORMANT_REPLY_TIMEOUT_MS as timeout } from './dormant-guardian-policy.js';

describe('dormant guardian eligibility', () => {
  const request = { from: 'TC', to: 'RES', body: 'help', kind: 'request' };
  test('selects dormant requests but not live recipients or informational mail', () => {
    expect(shouldRouteToDormantGuardian(request, { isLive: () => false })).toBe(true);
    expect(shouldRouteToDormantGuardian(request, { isLive: () => true })).toBe(false);
    expect(shouldRouteToDormantGuardian({ ...request, kind: 'info' })).toBe(false);
    expect(shouldRouteToDormantGuardian({ ...request, kind: 'question' })).toBe(true);
  });
  test('preserves REL release coordination exception and sender self-posts', () => {
    expect(shouldRouteToDormantGuardian({ ...request, to: 'REL', kind: 'coord', intent: 'request' })).toBe(false);
    expect(shouldRouteToDormantGuardian({ ...request, from: 'RES' })).toBe(false);
  });
});

describe('dormant guardian decision', () => {
  test('run identity is stable per message and rejects invalid IDs', () => {
    expect(dormantGuardianRunId(42)).toBe('dormant-guardian:42');
    expect(dormantGuardianRunId(42)).not.toBe(dormantGuardianRunId(43));
    for (const id of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => dormantGuardianRunId(id)).toThrow();
    }
  });
  const base = { createdAtMs: 1000, nowMs: 1000, hasReply: false };
  test('dispatch pending; do not redispatch a running request', () => {
    expect(decide({ ...base, state: 'pending' })).toBe('dispatch');
    expect(decide({ ...base, state: 'running' })).toBe('none');
  });
  test('escalates exactly at the deadline, including failed dispatch', () => {
    expect(decide({ ...base, state: 'running', nowMs: 1000 + timeout - 1 })).toBe('none');
    expect(decide({ ...base, state: 'running', nowMs: 1000 + timeout })).toBe('escalate');
    expect(decide({ ...base, state: 'pending', nowMs: 1000 + timeout })).toBe('escalate');
  });
  test('reply and terminal state suppress repeated escalation', () => {
    expect(decide({ ...base, state: 'running', hasReply: true, nowMs: 1000 + timeout })).toBe('none');
    expect(decide({ ...base, state: 'escalated', nowMs: 1000 + timeout })).toBe('none');
    expect(decide({ ...base, state: 'replied', nowMs: 1000 + timeout })).toBe('none');
  });
  test('a reply prevents dispatch even while pending and prevents escalation after the deadline', () => {
    expect(decide({ ...base, state: 'pending', hasReply: true })).toBe('none');
    expect(decide({ ...base, state: 'pending', hasReply: true, nowMs: 1000 + timeout + 1 })).toBe('none');
  });
  test('rejects invalid clocks', () => {
    expect(() => decide({ ...base, state: 'pending', nowMs: NaN })).toThrow();
    expect(() => decide({ ...base, state: 'pending', createdAtMs: Infinity })).toThrow();
  });
});
