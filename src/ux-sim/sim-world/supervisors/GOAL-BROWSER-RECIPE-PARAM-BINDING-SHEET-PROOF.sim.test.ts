import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-RECIPE-PARAM-BINDING-SHEET-PROOF.js';

test('sheet CLI → three browser runs and receipts; invalid rows preflight and failed rows stop', async () => {
  const events: unknown[] = [];
  const ctx = { universeRoot: tmpdir(), recorder: { event: (_: string, data: unknown) => events.push(data) } };
  expect(await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toEqual([{ executions: 3, receipts: 3, stoppedRow: 2 }]);
});
