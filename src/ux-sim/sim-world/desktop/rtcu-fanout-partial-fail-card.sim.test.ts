import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-fanout-partial-fail-card.js';

for (const seed of [1, 2]) test(`partial failure card, seed ${seed}`, async () => {
  const scenario = simWorldScenarios[0]!;
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios).toContainEqual({
    id: scenario.id, module: 'src/ux-sim/sim-world/desktop/rtcu-fanout-partial-fail-card.ts',
  });
  const universeRoot = mkdtempSync(join(tmpdir(), 'fanout-partial-'));
  const events: { name: string; data: unknown }[] = [];
  try {
    const context = { world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
      random: () => 0, device: () => { throw Error('No external devices'); },
      recorder: { event: (name: string, data: unknown) => { events.push({ name, data }); } },
    } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(context)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ name: 'desktop.fanout-live-card', data: { status: 'partial', receipts: 2 } });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
