import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HOT-FILE-SPLIT-WIN-RECEIPT-AUTO-RUNNER-9F8372.js';

test('supervisors/HOT-FILE-SPLIT-WIN-RECEIPT-AUTO-RUNNER-9F8372 scene passes', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['HOT-FILE-SPLIT-WIN-RECEIPT-AUTO-RUNNER-9F8372']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-hot-win-receipt-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'HOT-FILE-SPLIT-WIN-RECEIPT-AUTO-RUNNER-9F8372',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
