import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { observeParkResume, simWorldScenarios } from './rail-park-resume.js';

const SEEDS = [1, 2, 3] as const;

test('RAIL-PARK-RESUME drives registered rail service handlers through simCli across three seeds', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['RAIL-PARK-RESUME']);
  const baselines = new Set<string>();
  for (const seed of SEEDS) {
    const observed = await observeParkResume(seed);
    expect(observed.kept).toBe(true);
    expect(observed.receipted).toBe(true);
    expect(observed.outsideHeld).toBe(true);
    baselines.add(observed.baseline);
    const configDir = mkdtempSync(join(tmpdir(), `rail-park-scene-${seed}-`));
    try {
      const result = await simCli(
        ['--config-dir', configDir, 'sim', 'world', 'run', 'supervisors', '--only', 'RAIL-PARK-RESUME', '--seed', String(seed), '--engine', 'legacy'],
        { mode: 'spawn', stateRoot: configDir, configRoot: configDir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 120_000 },
      );
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  }
  expect(baselines.size).toBe(1);
}, 180_000);
