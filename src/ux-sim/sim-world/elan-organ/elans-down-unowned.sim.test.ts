import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './elans-down-unowned.js';

test('elan-organ exercises supervisor recovery through the registered scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'elans-down-unowned-'));
  try {
    const [scene] = simWorldScenarios;
    expect(scene?.id).toBe('ELANS-DOWN-UNOWNED');
    if (!scene) throw new Error('Missing supervisor recovery scene');
    const result = await scene.run({
      world: 'elan-organ',
      scenarioId: 'ELANS-DOWN-UNOWNED',
      seed: 1,
      engine: 'legacy',
      universeRoot,
      recorder: createSimWorldRecorder({
        dir: join(universeRoot, 'receipt'), world: 'elan-organ',
        scenario: 'ELANS-DOWN-UNOWNED', engine: 'legacy', seed: 1,
      }),
      random: () => 0.5,
      device: () => { throw new Error('Unexpected simulation device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    });
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
