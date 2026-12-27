import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './office-rollout-retry.js';
import { createSimWorldRecorder } from '../recorder.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'rollout-retry-'));
  try {
    const context = { world: 'desktop', scenarioId: scene.id, seed: 1, engine: 'legacy' as const, universeRoot: root };
    const recorder = createSimWorldRecorder({ ...context, scenario: scene.id, dir: join(root, 'records') });
    expect(await scene.run({ ...context, recorder, random: () => 0,
      device: () => { throw Error('unexpected device'); }, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
