import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './promise-kept-judge-collect-changed-only.js';
import { simWorldScenarios as changedOnlyScenarios } from './judge-collect-changed-only.js';

test('PROMISE-KEPT-JUDGE-COLLECT-CHANGED-ONLY real scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'promise-kept-collect-'));
  try {
    const scene = simWorldScenarios[0]!;
    const out = await scene.run({ universeRoot, seed: 0, world: 'judge', scenarioId: scene.id, engine: 'graph', random: () => 0,
      recorder: { event: () => {} }, device: () => { throw new Error('no device'); },
    } as unknown as Parameters<typeof scene.run>[0]);
    expect(out).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('changed-only scene completes its same-process reuse pass twice', async () => {
  for (let i = 0; i < 2; i++) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'judge-collect-repeat-'));
    try {
      const scene = changedOnlyScenarios[0]!;
      const out = await scene.run({ universeRoot, seed: 0, world: 'judge', scenarioId: scene.id, engine: 'graph', random: () => 0,
        recorder: { event: () => {} }, device: () => { throw new Error('no device'); },
      } as unknown as Parameters<typeof scene.run>[0]);
      expect(out).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
}, 120_000);
