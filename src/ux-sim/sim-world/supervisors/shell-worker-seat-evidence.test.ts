import { expect, test } from 'bun:test';
import { firstSeatShellGap } from './shell-worker-seat-evidence.js';

test('reports the first missing live proof even when later assertions failed', () => {
  expect(firstSeatShellGap({
    elapsedMs: 20_000,
    settledBeforeExit: true,
    completionEvents: 0,
  })).toEqual({ assertion: 'sameTabAndWorker', verdict: 'unproven' });
});

test('identifies the first failed live assertion after a long shell completes', () => {
  expect(firstSeatShellGap({ elapsedMs: 20_000, settledBeforeExit: false }))
    .toEqual({ assertion: 'settledBeforeExit', verdict: 'failed' });
});

test('requires a duration strictly over ten seconds', () => {
  expect(firstSeatShellGap({ elapsedMs: 10_000 }))
    .toEqual({ assertion: 'elapsedMs', verdict: 'failed' });
});

test('accepts a complete observation with exactly one completion and notice', () => {
  expect(firstSeatShellGap({
    elapsedMs: 20_000,
    settledBeforeExit: true,
    sameTabAndWorker: true,
    completionEvents: 1,
    notices: 1,
    fullOutputReadable: true,
  })).toBeUndefined();
});
