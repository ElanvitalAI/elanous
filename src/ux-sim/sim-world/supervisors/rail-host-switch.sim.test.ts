import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './rail-host-switch.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rail-switch-'));
  const options = { world: 'supervisors', scenario: scene.id, seed: 1, engine: 'graph' as const };
  try {
    const recorder = createSimWorldRecorder({ ...options, dir: join(universeRoot, 'record') });
    expect(await scene.run({ ...options, scenarioId: scene.id, universeRoot, recorder,
      device() { throw Error('unexpected device'); }, random: () => 0.5, readProduct: () => { throw new Error('Unexpected product read'); } })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
