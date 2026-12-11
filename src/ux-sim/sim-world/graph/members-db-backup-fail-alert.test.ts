import { test, expect } from 'bun:test';
import { classifyMemberProbeObservation, evaluateUnifiedMemberApiProbe, type MemberProbeObservation } from '../../../kit/member-api-probe/index.js';

const get: MemberProbeObservation = { source: 'member-api-watch', endpoint: '/v1/members', httpStatus: 401, authenticated: false, latencyMs: 0, observedAtIso: '2026-12-01T12:00:00Z' };

test('signup POST failure remains visible alongside a healthy GET auth boundary', () => {
  const post: MemberProbeObservation = { ...get, method: 'POST' };
  const report = evaluateUnifiedMemberApiProbe([get, post]);
  expect(report.overall).toBe('red');
  expect(report.checks[1]?.reason).toBe('http-failure:401');
  expect(report.checks[1]?.isRed).toBe(true);
});

test('GET and unrelated observations retain their existing classifications', () => {
  const expected = { source: 'member-api-watch', endpoint: '/v1/members', httpStatus: 401, disposition: 'expected-auth-boundary', isRed: false, suppressedFalseRed: true, reason: 'unauthenticated-probe-401-expected' } as const;
  expect(classifyMemberProbeObservation(get)).toEqual(expected);
  expect(classifyMemberProbeObservation({ ...get, method: 'GET' })).toEqual(expected);
  expect(classifyMemberProbeObservation({ ...get, source: 'webchat-smoke', method: 'POST' }).disposition).toBe('expected-auth-boundary');
  expect(classifyMemberProbeObservation({ ...get, method: 'POST', httpStatus: 200 }).disposition).toBe('green');
});
