import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-50305-PROOF.js';

test('rehearsal repairs through the real process', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rehearsal-repair-'));
  const ctx = { universeRoot, recorder: { event() {} } };
  expect(await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
}, 180000);
