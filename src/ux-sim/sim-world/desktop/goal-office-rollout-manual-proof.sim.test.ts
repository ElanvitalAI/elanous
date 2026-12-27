import { expect, test } from 'bun:test';
import { officeDocTimeoutMs } from '../../../../scripts/office-rollout-doc-check.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-office-rollout-manual-proof.js';
import { createSimWorldRecorder } from '../recorder.js';
import { productReader } from '../product-files.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'office-manual-scene-'));
  const events: string[] = [];
  const recorder = { ...createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: scene.id, engine: 'legacy', seed: 1 }), event(name: string) { events.push(name); } };
  try {
    expect(await scene.run({ world: 'desktop', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot,
      random: () => 0, device: () => { throw Error('Documentation needs no native device'); },
      ...{
      readProduct: () => { throw new Error('Unexpected product read'); },
      },
      readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
    })).toEqual({ ok: true });
    expect(events).toEqual(['desktop.office-rollout.doc-check']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, officeDocTimeoutMs);
