import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { missionLandingWait } from './mission-window.js';
import { parseLandTrainPolicy, type Car } from './plan.js';
import { operatorMemo } from './queue.js';

const source = readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8');
const policy = parseLandTrainPolicy(source);
const cars = [{ missionCell: 'CELL' }] as Car[];
test('four landing minutes, hour rollover and non-mission traffic', () => {
  for (const minute of [1, 16, 31, 46]) {
    const at = Date.UTC(2026, 11, 21, 0, minute);
    expect(missionLandingWait(cars, policy, at - 1)).toBe(at);
    expect(missionLandingWait(cars, policy, at)).toBeNull();
    expect(missionLandingWait(cars, policy, at + 59_999)).toBeNull();
  }
  expect(missionLandingWait(cars, policy, Date.UTC(2026, 11, 21, 0, 59))).toBe(Date.UTC(2026, 11, 21, 1, 1));
  expect(missionLandingWait([{}] as Car[], policy, Date.UTC(2026, 11, 21))).toBeNull();
});
test('policy minutes are bounded, sorted, unique and reject an empty calendar', () => {
  const replace = (value: string) => source.replace('mission_landing_minutes: [1, 16, 31, 46]', 'mission_landing_minutes: ' + value);
  expect(parseLandTrainPolicy(replace('[100, -5, 16.9, 16]')).missionLandingMinutes).toEqual([0, 16, 59]);
  expect(() => parseLandTrainPolicy(replace('[]'))).toThrow('nonempty numeric list');
});
test('legacy long harvest notes retain mission identity across requeue truncation', () => {
  const memo = operatorMemo('p0 head=' + 'a'.repeat(40) + ' receipt=' + 'b'.repeat(100) + ' · mission-harvest CELL');
  expect(memo).toStartWith('mission-harvest CELL');
  expect(operatorMemo(memo + ' · requeued by land train: wait')).toStartWith('mission-harvest CELL');
});
