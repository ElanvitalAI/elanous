import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REBUILD-PR-52790-PROOF.js';

test('PR-LEAD reads in a read seat when the fleet has no room', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-52790-proof-'));
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: simWorldScenarios[0]!.id,
      seed: 1,
      engine: 'graph',
      universeRoot: root,
      recorder: { event: () => {} },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
