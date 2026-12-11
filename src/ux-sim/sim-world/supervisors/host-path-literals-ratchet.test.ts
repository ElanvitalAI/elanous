import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';

test('the host path ratchet scene checks rejection and preservation', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'host-path-ratchet-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', runId: 'host-path-ratchet', only: 'HOST-PATH-LITERALS-RATCHET', seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null });
    expect(summary.scenarios.map(({ actual, verdict }) => ({ actual, verdict }))).toEqual([{ actual: 'pass', verdict: 'pass' }]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60000);

test('tree CLI runs the real scene in an isolated test universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-path-cli-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await simCli(['--config-dir', join(root, 'config'), 'sim', 'world', 'run', 'supervisors', '--only', 'HOST-PATH-LITERALS-RATCHET', '--seed', String(seed), '--run-id', `host-path-${seed}`], {
        mode: 'spawn', stateRoot: root, configRoot: join(root, 'config'), env: { HOME: root }, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60000,
      });
      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: '' });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180000);
