import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-RECEIPT-FRAME-HASH-PROOF.js';

test('supervisors/GOAL-RTCU-RECEIPT-FRAME-HASH-PROOF scene passes', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-RTCU-RECEIPT-FRAME-HASH-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-rtcu-receipt-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-RTCU-RECEIPT-FRAME-HASH-PROOF',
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
