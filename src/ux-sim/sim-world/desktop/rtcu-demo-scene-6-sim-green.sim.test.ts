import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-demo-scene-6-sim-green.js';

for (const seed of [1, 2]) test(`scene six: real entries, seed ${seed}`, async () => {
  const scenario = simWorldScenarios[0]!;
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios).toContainEqual({
    id: scenario.id, module: 'src/ux-sim/sim-world/desktop/rtcu-demo-scene-6-sim-green.ts',
  });
  const universeRoot = mkdtempSync(join(tmpdir(), 'scene-six-'));
  const events: string[] = [];
  try {
    const context = { world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
      random: () => seed / 3, device: () => { throw Error('No external devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: { event: (name: string) => { events.push(name); } },
    } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(context)).toEqual({ ok: true });
    expect(events).toEqual(['scene6.fanout', 'scene6.fanout', 'scene6.unexpected-screen', 'scene6.remote-consent']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
