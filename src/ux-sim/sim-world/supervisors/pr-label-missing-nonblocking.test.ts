import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { observeMissingLabel, simWorldScenarios } from './pr-label-missing-nonblocking.js';

const SEEDS = [1, 2, 3] as const;

test('PR-LABEL-MISSING-NONBLOCKING drives the registered draft-PR handler through simCli across three seeds', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['PR-LABEL-MISSING-NONBLOCKING']);
  const baselines = new Set<string>();
  for (const seed of SEEDS) {
    const observed = await observeMissingLabel(seed);
    expect(observed.opened).toBe(true);
    expect(observed.number).toBe(44870);
    expect(observed.outsideHeld).toBe(true);
    baselines.add(observed.baseline);
    const configDir = mkdtempSync(join(tmpdir(), `pr-label-scene-${seed}-`));
    try {
      const result = await simCli(
        ['--config-dir', configDir, 'sim', 'world', 'run', 'supervisors', '--only', 'PR-LABEL-MISSING-NONBLOCKING', '--seed', String(seed), '--engine', 'legacy'],
        { mode: 'spawn', stateRoot: configDir, configRoot: configDir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 120_000 },
      );
      expect(result.exitCode, `${result.stdout.slice(-2000)}\n${result.stderr.slice(-2000)}`).toBe(0);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  }
  expect(baselines.size).toBe(1);
}, 180_000);
