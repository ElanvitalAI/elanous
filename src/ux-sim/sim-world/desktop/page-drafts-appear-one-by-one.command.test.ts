import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('desktop PAGE-DRAFTS-APPEAR-ONE-BY-ONE command exits successfully', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'page-drafts-command-'));
  try {
    const result = await simCli(['sim', 'run', 'desktop/PAGE-DRAFTS-APPEAR-ONE-BY-ONE'], {
      mode: 'spawn', stateRoot, allowPaths: [['sim', 'run']], timeoutMs: 60_000,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain('GREEN desktop:desktop/PAGE-DRAFTS-APPEAR-ONE-BY-ONE');
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 65_000);
