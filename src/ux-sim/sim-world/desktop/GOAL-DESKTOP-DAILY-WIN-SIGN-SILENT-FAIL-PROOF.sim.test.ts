import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldRecorder } from '../types.js';
import { simWorldScenarios } from './GOAL-DESKTOP-DAILY-WIN-SIGN-SILENT-FAIL-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'daily-win-'));
  try {
    expect(await scene.run({
      world: 'desktop', scenarioId: scene.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device() { throw new Error('Unexpected device'); },
      recorder: { event() {} } as unknown as SimWorldRecorder,
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
