import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('DESKTOP-PUSH-NOTIFY delivers and updates one approval across opted-in devices', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'desktop-push-notify-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop',
      only: 'DESKTOP-PUSH-NOTIFY',
      engine: 'both',
      seed: 1,
      stateRoot,
      runId: 'desktop-push-notify-test',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(2);
    for (const scene of result.scenarios) {
      expect(scene, scene.diffFirstLine ?? undefined).toMatchObject({ actual: 'pass', verdict: 'pass' });
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
