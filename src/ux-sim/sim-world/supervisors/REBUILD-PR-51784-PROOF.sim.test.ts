import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REBUILD-PR-51784-PROOF.js';

test.each([1, 2])('mission never writes host config proof · seed %i', async (seed) => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-51784-'));
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: simWorldScenarios[0]!.id,
      seed,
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
