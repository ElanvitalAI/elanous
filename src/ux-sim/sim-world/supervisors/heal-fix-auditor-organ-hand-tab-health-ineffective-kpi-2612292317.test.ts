import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './heal-fix-auditor-organ-hand-tab-health-ineffective-kpi-2612292317.js';

test('the auditor replay proceeds through the repaired hand graph', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hand-audit-proof-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: simWorldScenarios[0]!.id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
