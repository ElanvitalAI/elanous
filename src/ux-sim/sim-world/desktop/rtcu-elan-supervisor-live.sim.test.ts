import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-elan-supervisor-live.js';

test('RTCU-ELAN-SUPERVISOR-LIVE: drive normal, runaway, scope and fail-closed on two seeds', async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(
    ({ id }) => id === 'RTCU-ELAN-SUPERVISOR-LIVE')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'supervisor-live-'));
  try {
    for (const seed of [1, 2]) {
      const events: unknown[] = [];
      const ctx = { universeRoot, seed, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'normal', applied: 2, stops: 0, desktopStops: 0 }));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'repeat', stops: 1, stopCalls: 1 }));
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
