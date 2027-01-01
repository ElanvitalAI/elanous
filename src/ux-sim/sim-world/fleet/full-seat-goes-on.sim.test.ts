import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './full-seat-goes-on.js';

test('fleet/FULL-SEAT-GOES-ON at two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'full-seat-'));
  try {
    for (const seed of [1, 7]) {
      const ctx = { world: 'fleet', scenarioId: 'FULL-SEAT-GOES-ON', seed, engine: 'fleet', universeRoot: join(root, String(seed)), recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
