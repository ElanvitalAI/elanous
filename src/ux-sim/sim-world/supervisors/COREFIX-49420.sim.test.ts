import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './COREFIX-49420.js';
import type { SimWorldScenarioContext } from '../types.js';

test('route retains a landed card after a throwing evidence write', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-49420-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'COREFIX-49420', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, result.ok ? '' : String(result.diff)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
