import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REBUILD-PR-51134-PROOF.js';

test.each([1, 2])('recipe-less capability gap becomes one structural recovery · seed %i', async seed => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-51134-'));
  try {
    const makeCtx = (id: string, universeRoot: string) => ({
      world: 'supervisors',
      scenarioId: id,
      seed,
      engine: 'graph',
      universeRoot,
      recorder: { event: () => {} },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    }) as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(makeCtx(simWorldScenarios[0]!.id, join(root, 'proof')))).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
