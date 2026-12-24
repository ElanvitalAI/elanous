import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './orphan-adopt-archive-atomic.js';

test('ops/ORPHAN-ADOPT-ARCHIVE-ATOMIC passes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-orphan-adopt-'));
  try {
    const ctx = { world: 'ops', scenarioId: 'ORPHAN-ADOPT-ARCHIVE-ATOMIC', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
