import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios } from './JUDGE-SIGN-CAP-RACE-LOCK-FU.js';

test('the registered supervisor scene holds the last signing slot across overlapping ticks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sign-cap-scene-'));
  try {
    const scene = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(
      row => row.id === 'SUPERVISORS-JUDGE-SIGN-CAP-RACE-LOCK-FU',
    );
    expect(scene?.module).toBe('src/ux-sim/sim-world/supervisors/JUDGE-SIGN-CAP-RACE-LOCK-FU.ts');
    expect(simWorldScenarios[0]!.id).toBe('SUPERVISORS-JUDGE-SIGN-CAP-RACE-LOCK-FU');
    const events: string[] = [];
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event(name: string) { events.push(name); } },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['judge.overlap', 'judge.cap-held']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
