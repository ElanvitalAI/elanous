import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-6A4058C564034DE5436A-874-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
test('a refused capsule batch pins to one durable recovery incident across re-placement', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});
