import { expect, test } from 'bun:test';
import { officeDocTimeoutMs } from '../../../../scripts/office-rollout-doc-check.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-office-rollout-manual-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'office-manual-scene-'));
  const events: string[] = [];
  try {
    expect(await scene.run({ world: 'desktop', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot,
      random: () => 0, device: () => { throw Error('Documentation needs no native device'); },
      recorder: { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'],
    })).toEqual({ ok: true });
    expect(events).toEqual(['desktop.office-rollout.doc-check']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, officeDocTimeoutMs);
