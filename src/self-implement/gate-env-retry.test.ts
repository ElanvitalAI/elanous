import { describe, expect, test } from 'bun:test';
import { classifyGateEnvDeficit, formatUnavailableGateDiagnostic, isUnconfirmedUnavailableGateResult } from './gate-env-retry.js';

describe('classifyGateEnvDeficit', () => {
  const none = { introduced: 0, preexisting: 0, unknown: 1, childResponsibility: 'none' };
  test('infrastructure-failure is an environment deficit; test-result-unavailable alone is not', () => {
    const unavailable = { passed: false, reflectGateFacts: { ...none, unknownReason: 'test-result-unavailable' } };
    const verdict = classifyGateEnvDeficit(unavailable);
    expect(verdict).toEqual({ envDeficit: false, reason: 'no-env-signal' });
    expect(isUnconfirmedUnavailableGateResult(unavailable, verdict)).toBe(true);
    expect(classifyGateEnvDeficit({ passed: false, reflectGateFacts: { ...none, unknownReason: 'infrastructure-failure' } })).toEqual({ envDeficit: true, kind: 'infrastructure-failure' });
    expect(classifyGateEnvDeficit({
      passed: false,
      log: "fatal: Unable to create '/r/.git/index.lock': File exists.",
      reflectGateFacts: { ...none, unknownReason: 'test-result-unavailable' },
    })).toEqual({ envDeficit: true, kind: 'git-lock' });
  });
  test('formatUnavailableGateDiagnostic redacts secrets, bounds length, and returns undefined when empty', () => {
    expect(formatUnavailableGateDiagnostic(undefined)).toBeUndefined();
    expect(formatUnavailableGateDiagnostic('   \n\t  ')).toBeUndefined();
    expect(formatUnavailableGateDiagnostic('could not measure')).toBeUndefined();
    expect(formatUnavailableGateDiagnostic('측정 불가')).toBeUndefined();
    const secret = 'OPENROUTER_API_KEY=sk-or-v1-abcdefghijklmnopqrstuvwxyz0123456789';
    const formatted = formatUnavailableGateDiagnostic(`runner crashed\n${secret}`);
    expect(formatted).toContain('runner crashed');
    expect(formatted).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });
  test('log vocabulary: index.lock · heap OOM · network timeout (could not measure alone is unconfirmed)', () => {
    expect(classifyGateEnvDeficit({ passed: false, log: "fatal: Unable to create '/r/.git/index.lock': File exists." })).toMatchObject({ kind: 'git-lock' });
    expect(classifyGateEnvDeficit({ passed: false, log: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory' })).toMatchObject({ kind: 'out-of-memory' });
    const unmeasured = { passed: false, log: '[typecheck] tsc could not measure' };
    const unmeasuredVerdict = classifyGateEnvDeficit(unmeasured);
    expect(unmeasuredVerdict).toEqual({ envDeficit: false, reason: 'no-env-signal' });
    expect(isUnconfirmedUnavailableGateResult(unmeasured, unmeasuredVerdict)).toBe(true);
    const koreanUnmeasured = { passed: false, log: '측정 불가' };
    const koreanVerdict = classifyGateEnvDeficit(koreanUnmeasured);
    expect(koreanVerdict).toEqual({ envDeficit: false, reason: 'no-env-signal' });
    expect(isUnconfirmedUnavailableGateResult(koreanUnmeasured, koreanVerdict)).toBe(true);
    expect(classifyGateEnvDeficit({ passed: false, log: 'GET https://registry.npmjs.org/x error: ETIMEDOUT' })).toMatchObject({ kind: 'network-timeout' });
  });
  test('introduced failures and child responsibility are never environment deficits', () => {
    expect(classifyGateEnvDeficit({ passed: false, log: 'index.lock', reflectGateFacts: { introduced: 1, unknownReason: 'test-result-unavailable' } })).toEqual({ envDeficit: false, reason: 'introduced' });
    expect(classifyGateEnvDeficit({ passed: false, log: 'index.lock', reflectGateFacts: { introduced: 0, childResponsibility: 'child' } })).toEqual({ envDeficit: false, reason: 'child-responsible' });
  });
  test('a non-retryable unknownReason wins over environment words in the log (mixed signal)', () => {
    expect(classifyGateEnvDeficit({ passed: false, log: 'index.lock · JavaScript heap out of memory', reflectGateFacts: { ...none, unknownReason: 'module-load-error' } })).toEqual({ envDeficit: false, reason: 'non-retryable-reason' });
    expect(classifyGateEnvDeficit({ passed: false, log: 'ETIMEDOUT', reflectGateFacts: { ...none, unknownReason: 'budget-exceeded' } })).toEqual({ envDeficit: false, reason: 'non-retryable-reason' });
  });
  test('non-retryable reasons and plain failures stay out', () => {
    expect(classifyGateEnvDeficit({ passed: false, log: 'x', reflectGateFacts: { ...none, unknownReason: 'budget-exceeded' } })).toEqual({ envDeficit: false, reason: 'non-retryable-reason' });
    expect(classifyGateEnvDeficit({ passed: false, log: 'x', reflectGateFacts: { ...none, unknownReason: 'module-load-error' } })).toEqual({ envDeficit: false, reason: 'non-retryable-reason' });
    expect(classifyGateEnvDeficit({ passed: false, log: '[test] 1 fail: expected 2 got 3' })).toEqual({ envDeficit: false, reason: 'no-env-signal' });
    expect(classifyGateEnvDeficit({ passed: true, log: 'index.lock' })).toEqual({ envDeficit: false, reason: 'passed' });
  });
  test('hostParity: spot RED with fixed peer GREEN is infrastructure-failure; both RED or unknown peer stays failed', () => {
    expect(classifyGateEnvDeficit({ passed: false, log: 'spot failure', hostParity: { hostKind: 'spot', peerPassed: true } })).toEqual({ envDeficit: true, kind: 'infrastructure-failure' });
    expect(classifyGateEnvDeficit({ passed: false, log: 'real failure', hostParity: { hostKind: 'spot', peerPassed: false } })).toEqual({ envDeficit: false, reason: 'no-env-signal' });
    expect(classifyGateEnvDeficit({ passed: false, log: 'spot failure', hostParity: { hostKind: 'spot' } })).toEqual({ envDeficit: false, reason: 'no-env-signal' });
    expect(classifyGateEnvDeficit({ passed: false, log: 'fixed failure', hostParity: { hostKind: 'fixed', peerPassed: true } })).toEqual({ envDeficit: false, reason: 'no-env-signal' });
    expect(classifyGateEnvDeficit({ passed: false, log: 'spot failure', reflectGateFacts: { introduced: 1 }, hostParity: { hostKind: 'spot', peerPassed: true } })).toEqual({ envDeficit: false, reason: 'introduced' });
    expect(classifyGateEnvDeficit({ passed: true, hostParity: { hostKind: 'spot', peerPassed: true } })).toEqual({ envDeficit: false, reason: 'passed' });
  });
});
