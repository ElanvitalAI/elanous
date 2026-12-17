import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-elan-supervisor.js';

test('RTCU-ELAN-SUPERVISOR is registered in elan and stops runaway runs without false positives', async () => {
  const pack = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(({ id }) => id === 'RTCU-ELAN-SUPERVISOR')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-sup-'));
  const events: string[] = [];
  try {
    for (const seed of [1, 2]) {
      const ctx = { universeRoot, seed, recorder: { event: (name: string) => { events.push(name); } } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
    expect(events.slice(0, 4)).toEqual(['rtcu-sup.normal', 'rtcu-sup.stops', 'rtcu-sup.fail-closed', 'rtcu-sup.universe']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);
