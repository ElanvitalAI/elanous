import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';

test('wait-lines-reason scene runs twice in the same stateRoot and passes green', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'wait-lines-scene-'));
  try {
    for (const runId of ['wait-lines-1', 'wait-lines-2']) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        runId,
        only: 'WAIT-LINES-NEED-REASON',
        seed: 1,
        engine: 'graph',
        stateRoot,
        isolate: 'inline',
        expectBaseFile: null,
      });
      expect(summary.scenarios.map(({ actual, verdict }) => ({ actual, verdict }))).toEqual([{ actual: 'pass', verdict: 'pass' }]);
      expect(summary.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);

test('CLI sim world run executes WAIT-LINES-NEED-REASON in an isolated test universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wait-lines-cli-'));
  try {
    const result = await simCli(
      ['--config-dir', join(root, 'config'), 'sim', 'world', 'run', 'supervisors', '--only', 'WAIT-LINES-NEED-REASON', '--seed', '1', '--run-id', 'wait-lines-cli-1'],
      { mode: 'spawn', stateRoot: root, configRoot: join(root, 'config'), env: { HOME: root }, allowPaths: [['sim', 'world', 'run']] },
    );
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: '' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
