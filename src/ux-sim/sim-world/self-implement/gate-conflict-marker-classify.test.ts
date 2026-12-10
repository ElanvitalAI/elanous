import { expect, test } from 'bun:test';
import { classifyGateEnvDeficit } from '../../../self-implement/gate-env-retry.js';

test('conflict marker failure is not retried as infrastructure', () => {
  expect(classifyGateEnvDeficit({
    passed: false,
    log: 'src/example.ts:2: conflict-markers',
    reflectGateFacts: { unknownReason: 'infrastructure-failure' },
  })).toEqual({ envDeficit: false, reason: 'conflict-markers' });
});

test('TypeScript conflict diagnostics override an infrastructure baseline', () => {
  expect(classifyGateEnvDeficit({
    passed: false,
    log: 'src/example.ts(2,1): error TS1185: Merge conflict marker encountered.',
    reflectGateFacts: { unknownReason: 'infrastructure-failure' },
  })).toEqual({ envDeficit: false, reason: 'conflict-markers' });
});

test('git diff --check conflict diagnostics override infrastructure failure', () => {
  expect(classifyGateEnvDeficit({
    passed: false,
    log: 'src/example.ts:2: leftover conflict marker',
    reflectGateFacts: { unknownReason: 'infrastructure-failure' },
  })).toEqual({ envDeficit: false, reason: 'conflict-markers' });
});

test('test names mentioning conflict-markers do not suppress infrastructure retry', () => {
  expect(classifyGateEnvDeficit({
    passed: false,
    log: 'src/foo.test.ts:2: test "conflict-markers" failed: ECONNRESET',
    reflectGateFacts: { unknownReason: 'infrastructure-failure' },
  })).toEqual({ envDeficit: true, kind: 'infrastructure-failure' });
});

test('genuine infrastructure failures remain retryable', () => {
  expect(classifyGateEnvDeficit({
    passed: false,
    log: 'fatal: cannot create index.lock',
    reflectGateFacts: { unknownReason: 'infrastructure-failure' },
  })).toEqual({ envDeficit: true, kind: 'infrastructure-failure' });
});
