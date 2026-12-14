import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('gate-host/PREGATE-RECEIPT-TSC-OUTPUT on three seeds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await simCli(['--config-dir', dir, 'sim', 'world', 'run', 'gate-host', '--only', 'PREGATE-RECEIPT-TSC-OUTPUT', '--seed', String(seed), '--run-id', `output-${seed}`], { mode: 'spawn', stateRoot: dir, configRoot: dir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60000 });
      expect({ code: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toMatchObject({ code: 0 });
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 180000);
