import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-REAL-DEVICE-LANE-PROOF.js';

test('real device rehearsal gate through the desktop bridge', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: tmpdir() } as SimWorldScenarioContext)).toEqual({ ok: true });
}, 15000);
