import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-DEMO-SCENE-6-REAL-3X-PROOF.js';

test('scene 6: three distinct CLI receipts, failed middle run and changed roster stop the series', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'scene6-series-'));
  const events: unknown[] = [];
  const recorder = { event(_name: string, data: unknown) { events.push(data); } } as SimWorldScenarioContext['recorder'];
  try {
    const scene = simWorldScenarios[0]!;
    expect(await scene.run({ world: 'supervisors', scenarioId: scene.id, engine: 'legacy', seed: 1,
      universeRoot, recorder, random: () => 0, device: () => { throw Error('No native device required'); },
      readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
    })).toEqual({ ok: true });
    expect(events).toEqual([
      { mode: 'success', status: 'complete', consecutive: 3 },
      { mode: 'partial', status: 'failed', consecutive: 1 },
      { mode: 'roster-change', status: 'failed', consecutive: 1 },
    ]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
