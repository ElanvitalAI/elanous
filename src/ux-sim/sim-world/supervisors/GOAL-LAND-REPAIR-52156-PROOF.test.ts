import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-52156-PROOF.js';

test('proof reports a missing test runner as a failure with its cause', async () => {
  const previous = process.env.PATH;
  try {
    process.env.PATH = '';
    const result = await simWorldScenarios[0]!.run({ recorder: { event() {} } } as never);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('proof unexpectedly passed');
    expect(result.diff).toContain('ENOENT');
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
});
