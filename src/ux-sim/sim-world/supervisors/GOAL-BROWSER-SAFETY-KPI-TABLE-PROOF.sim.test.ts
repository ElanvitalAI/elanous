import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-SAFETY-KPI-TABLE-PROOF.js';

test('browser safety KPI: synthetic observations through the production CLI', async () => {
  const ctx = { universeRoot: tmpdir(), recorder: { event() {} } };
  expect(await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
});
