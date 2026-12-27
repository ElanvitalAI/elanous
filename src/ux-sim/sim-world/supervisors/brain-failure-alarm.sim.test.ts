import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brainAlarmPolicy } from '../../../kit/fleet-conductor/brain-alarm.js';
import { simWorldScenarios } from './brain-failure-alarm.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const s of simWorldScenarios) test(s.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'brain-alarm-'));
  try { expect(await s.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('a policy without the block has no alarm, and a wrong one is refused', () => {
  expect(brainAlarmPolicy(undefined)).toBeUndefined();
  // 출처: #56670 graphs/policies/fleet-conductor.yaml brain_alarm
  const good = { window_min: 30, fail_share: 0.3, ok_share: 0.85, min_jobs: 8, tell: ['OP'] };
  const overOne = { ...good, fail_share: 3 };
  expect(() => brainAlarmPolicy(overOne)).toThrow('fail_share');
  expect(() => brainAlarmPolicy({ ...good, tell: [] })).toThrow('tell');
});
