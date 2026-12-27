import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LAND-REPAIR-56024-SEEN.js';

test('LAND-REPAIR-56024-SEEN: person-set deadline expires without running; unset deadline waits', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-56024-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx: SimWorldScenarioContext = {
    world: 'desktop',
    scenarioId: simWorldScenarios[0]!.id,
    engine: 'legacy',
    seed: 1,
    universeRoot,
    random: () => 0,
    device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); },
    recorder: { event(kind: string, data: unknown) { events.push({ kind, data }); } } as unknown as SimWorldScenarioContext['recorder'],
  };
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { kind: 'repair56024.bounded-timeout', data: { timeoutMs: 120, writes: 0 } }, // 출처: #56024 the deadline this scene writes in its own config.json
      { kind: 'repair56024.unbounded-waited', data: { timeoutMs: null, writes: 1 } },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
