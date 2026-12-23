import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './failure-with-a-repair-keeps-it.js';

test('ops/FAILURE-WITH-A-REPAIR-KEEPS-IT keeps a repaired failure off the captain and closes it with its PR', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['FAILURE-WITH-A-REPAIR-KEEPS-IT']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repair-keeps-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'ops',
      scenarioId: 'FAILURE-WITH-A-REPAIR-KEEPS-IT',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
