import { test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cappedPulse, concurrentPulse } from './REAL-ROAD-GUARDIAN-PULSE-ONE-AT-A-TIME.js';

test('REAL-ROAD-GUARDIAN-PULSE-ONE-AT-A-TIME #57921', async () => {
  await concurrentPulse(mkdtempSync(join(tmpdir(), 'pulse-road-')));
}, 90000);
test('outer door uses policy and records the hung pulse', async () => {
  await cappedPulse(mkdtempSync(join(tmpdir(), 'pulse-cap-')));
}, 60000);
test('an earlier outer stop records the last step once', async () => {
  await cappedPulse(mkdtempSync(join(tmpdir(), 'pulse-early-')), true);
}, 60000);
