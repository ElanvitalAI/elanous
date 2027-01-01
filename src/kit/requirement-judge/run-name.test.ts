// RUN-NAMES-READ-ONCE: what a run id says, under the pattern that is asked, also when the pattern changes in between.
import { expect, test } from 'bun:test';
import { receiptNameParts } from '../../land-graph/pr-binding.js';
import { mainBaselineHead, runName } from './sim-evidence-receipts.js';

const h = 'a1b2c3d4e5f6', policy = (runIdBinding: string, baselineRunId: string) => ({ runIdBinding, mainRed: { baselineRunId } }) as Parameters<typeof runName>[1];

test('a run id is read by the pattern of the policy that asks, whichever was asked before', () => {
  const usual = policy('{pr}-{head12}', 'main-{head12}'), other = policy('{head12}.{pr}', 'base+{head12}');
  for (let i = 0; i < 2; i++) {
    expect(runName(`12-${h}-s1`, usual)).toEqual({ pr: { pr: 12, head12: h }, main12: null });
    expect(runName(`12-${h.toUpperCase()}`, usual).pr).toEqual({ pr: 12, head12: h });
    expect(runName(`main-${h}-s1`, usual)).toEqual({ pr: null, main12: h });
    expect(runName(`12-${h}x`, usual).pr).toBeNull();
    expect(runName(`${h}.12`, other)).toEqual({ pr: { pr: 12, head12: h }, main12: null });
    expect(runName(`12-${h}-s1`, other)).toEqual({ pr: null, main12: null });
    expect(runName(`base+${h}`, other).main12).toBe(h);
  }
});

test('the two readers under it keep no state between names', () => {
  for (let i = 0; i < 2; i++) {
    expect([receiptNameParts(`7-${h}`), receiptNameParts('7-short'), receiptNameParts(`8-${h}-s2`)]).toEqual([{ pr: 7, head12: h }, null, { pr: 8, head12: h }]);
    expect(receiptNameParts(`7-${h}`, '{pr}-only')).toBeNull();
    expect([mainBaselineHead(`main-${h}`, policy('', 'main-{head12}')), mainBaselineHead(`7-${h}`, policy('', 'main-{head12}'))]).toEqual([h, null]);
  }
});
