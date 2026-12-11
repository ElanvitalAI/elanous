import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './desktop-data-el-ids.js';

for (const seed of [1, 2, 3]) {
  test(`desktop data-el lint passes through the isolated tree CLI (seed ${seed})`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-data-el-ids-'));
    try {
      const [{ id }] = simWorldScenarios;
      const result = await simCli([
        '--config-dir', root, 'sim', 'world', 'run', 'desktop',
        '--only', id, '--seed', String(seed), '--run-id', 'data-el-proof',
      ], { mode: 'spawn', stateRoot: root, allowPaths: [['sim', 'world', 'run']] });
      if (result.exitCode !== 0) throw new Error(result.stdout + result.stderr);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', 'data-el-proof', 'summary.json'), 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios).toMatchObject([{ scenario: id, verdict: 'pass' }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
