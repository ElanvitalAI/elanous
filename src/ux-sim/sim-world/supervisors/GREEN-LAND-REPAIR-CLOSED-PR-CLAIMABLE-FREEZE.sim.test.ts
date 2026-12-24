import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-LAND-REPAIR-CLOSED-PR-CLAIMABLE-FREEZE.js';

test('freeze offers only the one open repair among three closed repairs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-land-freeze-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GREEN-LAND-REPAIR-CLOSED-PR-CLAIMABLE-FREEZE', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
