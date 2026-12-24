import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './KPI-FLOW-NOT-STOCK-GREENS.js';

for (const seed of [1, 2]) test(`greens_per_hour is flow (yellow→green transitions), not stock, on all three surfaces (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'kpi-flow-scene-'));
  try {
    const ctx = { universeRoot, seed, engine: 'graph', world: 'supervisors', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
