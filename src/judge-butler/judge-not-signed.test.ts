import { expect, test } from 'bun:test';
import { runUnsignedJudgeWindow } from '../ux-sim/sim-world/supervisors/judge-not-signed.js';

test('an executable own-E4 gap is repaired through the evidence desk and signed in the same window', async () => {
  const result = await runUnsignedJudgeWindow(1, true);
  expect(result.submitted).toEqual(result.repairable);
  expect(result.signed).toEqual(result.repairable);
  expect(result.unanswered).toEqual(result.ownerBlocked);
});
