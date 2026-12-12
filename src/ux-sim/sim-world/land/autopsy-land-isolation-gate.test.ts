import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './autopsy-land-isolation-gate.js';

test('tree CLI runs the real gate in an isolated universe for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'isolation-autopsy-'));
  try {
    for (const world of ['land', 'supervisors']) for (const seed of [1, 2, 3]) {
      const runId = `isolation-autopsy-${world}-${seed}`;
      const result = await simCli([`--test=${root}`, '--config-dir', root, 'sim', 'world', 'run', world, '--only', simWorldScenarios[0]!.id, '--seed', String(seed), '--run-id', runId], {
        mode: 'spawn', stateRoot: root, configRoot: root, env: { HOME: root }, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60000,
      });
      expect(result.exitCode, result.stderr || result.stdout).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict])).toEqual([[simWorldScenarios[0]!.id, 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 300000);
