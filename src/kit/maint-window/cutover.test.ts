import { expect, test } from 'bun:test';
import { verifyMaintWindow, type MaintWindowActivation } from './cutover.js';

test('maintenance cutover withholds PASS and leaves legacy jobs in place when rotation evidence is unreadable', () => {
  const activation: MaintWindowActivation = { duration: '2h', appliedAt: '2026-12-07T00:00:00.000Z' };
  const retired: string[] = [];
  const result = verifyMaintWindow(activation, {
    readRotation: () => { throw new Error('injected read failure'); },
    listLegacyJobs: () => ['host-maint.fixture'],
    retireLegacyJob: label => retired.push(label),
  });

  expect(result).toEqual({ status: 'unverified', error: 'injected read failure' });
  expect(retired).toEqual([]);
});
