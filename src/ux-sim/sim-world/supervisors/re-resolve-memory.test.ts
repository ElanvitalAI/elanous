import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('re-resolution memory is suggested at authoring in the isolated sim universe', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 're-resolve-memory-scene-'));
  try {
    const result = await simCli(['--config-dir', configDir, 'sim', 'run', 'supervisors/RE-RESOLVE-MEMORY', '--seeds', '1,2,3', '--engine', 'legacy'], {
      mode: 'spawn', allowPaths: [['sim', 'run']], configRoot: configDir, timeoutMs: 120_000,
    });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('GREEN supervisors:supervisors/RE-RESOLVE-MEMORY');
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}, 120_000);
