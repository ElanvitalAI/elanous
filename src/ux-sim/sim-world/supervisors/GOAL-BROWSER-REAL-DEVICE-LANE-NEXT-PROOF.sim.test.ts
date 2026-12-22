import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-REAL-DEVICE-LANE-NEXT-PROOF.js';

test('daily real device rows through the scheduled CLI entry', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: tmpdir() } as SimWorldScenarioContext)).toEqual({ ok: true });
}, 15000);
