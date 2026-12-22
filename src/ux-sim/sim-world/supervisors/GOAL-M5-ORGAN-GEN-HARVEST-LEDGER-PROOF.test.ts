import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-M5-ORGAN-GEN-HARVEST-LEDGER-PROOF.js';

test('C1 E1 U1: live event store to fresh CLI generation harvest rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-harvest-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // 출처: two isolated simCli invocations, each with its default 30s timeout.
