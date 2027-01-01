import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './captain-makes-elans-rest-c4.js';

test('fleet/CAPTAIN-MAKES-ELANS-REST-C4 records a complete cleanup receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-elans-c4-receipt-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CAPTAIN-MAKES-ELANS-REST-C4', seed: 1, engine: 'legacy',
      universeRoot: root, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find(event => event.name === 'captain.rest.cleanup')?.data).toEqual({
      elans: 2,
      remainingPrograms: 0,
      unreadableRecords: 0,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
