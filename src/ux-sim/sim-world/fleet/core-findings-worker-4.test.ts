import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './core-findings-worker-4.js';

test('CORE-FINDINGS-WORKER-4 preserves both pregate scenario paths', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'core-findings-worker-4-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CORE-FINDINGS-WORKER-4', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, readProduct: () => {},
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
