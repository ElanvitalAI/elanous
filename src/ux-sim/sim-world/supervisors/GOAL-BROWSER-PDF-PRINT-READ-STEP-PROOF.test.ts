import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-PDF-PRINT-READ-STEP-PROOF.js';

for (const seed of [1, 2]) test(`PDF save/read recipe receipts, seed ${seed}`, async () => {
  const events: unknown[] = [];
  const ctx = { seed, universeRoot: tmpdir(), recorder: { event: (_: string, data: unknown) => events.push(data) } };
  expect(await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toEqual([{ saved: 1, read: 1, receipts: 2, readFailure: 'read-failed', printFailure: 'unavailable' }]);
}, 20000);
