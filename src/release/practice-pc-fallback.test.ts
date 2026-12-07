import { expect, test } from 'bun:test';
import { evaluatePracticePcFallback } from './practice-pc-fallback.js';
import type { PracticePcFallbackEvent, PracticePcFallbackPolicy } from './practice-pc-fallback-contract.js';

const policy = {
  hostId: 'fixture-host', vmIds: ['fixture-1', 'fixture-2', 'fixture-3'],
  closesAt: '2026-12-12T23:59:59.999+09:00', version: '0.4.7',
} as const satisfies PracticePcFallbackPolicy;

test('requires a passing install and launch receipt from each assigned VM', () => {
  const receipts = policy.vmIds.map((vmId): PracticePcFallbackEvent => ({
    kind: 'desktop-smoke', hostId: policy.hostId, vmId, version: policy.version,
    install: 'passed', launch: 'passed', at: '2026-12-12T14:00:00+09:00', attachment: `${vmId}.log`,
  }));
  expect(evaluatePracticePcFallback(policy, [...receipts.slice(0, 2), receipts[0]!])).toEqual({
    outcome: 'pending', passedVmIds: ['fixture-1', 'fixture-2'], missingVmIds: ['fixture-3'],
  });
  expect(evaluatePracticePcFallback(policy, receipts).outcome).toBe('fallback-ready');
});
