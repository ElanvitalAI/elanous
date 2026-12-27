import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REBUILD-PR-51703-PROOF.js';
import { simWorldScenarios as boundaries } from './review-budget-stops-one-pr.js';

test.each([1, 2])('post-check repair and existing budget boundaries · seed %i', async seed => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-51703-'));
  try {
    const makeCtx = (id: string, universeRoot: string) => ({ world: 'supervisors', scenarioId: id, seed, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } }) as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(makeCtx(simWorldScenarios[0]!.id, join(root, 'proof')))).toEqual({ ok: true });
    for (const scene of boundaries) expect(await scene.run(makeCtx(scene.id, join(root, scene.id)))).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
