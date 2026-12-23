import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './BODY-CAPTAIN-CRASHED-HAND-ONCE.js';

test('supervisors/BODY-CAPTAIN-CRASHED-HAND-ONCE reports a crashed hand tab once through guardian patrol', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['BODY-CAPTAIN-CRASHED-HAND-ONCE']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-crashed-hand-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'BODY-CAPTAIN-CRASHED-HAND-ONCE',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    // Run a second time in the same folder: both runs must be green.
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
