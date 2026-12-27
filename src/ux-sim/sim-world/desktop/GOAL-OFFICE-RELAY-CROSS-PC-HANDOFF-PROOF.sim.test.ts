import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import { createSimWorldRecorder } from '../recorder.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './GOAL-OFFICE-RELAY-CROSS-PC-HANDOFF-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-relay-scene-'));
  try {
    const recorder = createSimWorldRecorder({ dir: root, world: 'desktop', scenario: scene.id, engine: 'legacy', seed: 1 });
    expect(await scene.run({ world: 'desktop', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot: root,
      random: () => 0, device: () => { throw new Error('No device'); },
      recorder,
      readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
    })).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registered desktop pack runs through the isolated SimKit CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-relay-cli-'));
  try {
    for (const scene of simWorldScenarios) {
      const result = await simCli(['sim', 'world', 'run', 'desktop', '--only', scene.id, '--seed', '1', '--run-id', scene.id],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 });
      expect(result.exitCode).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', scene.id, 'summary.json'), 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((r: { scenario: string; verdict: string }) => [r.scenario, r.verdict])).toEqual([[scene.id, 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
