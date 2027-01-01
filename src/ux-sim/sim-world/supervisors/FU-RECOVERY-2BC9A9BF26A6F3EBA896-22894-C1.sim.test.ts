import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('FU-RECOVERY-2BC9A9BF26A6F3EBA896-22894-C1 runs through the supervisor world', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-recovery-22894-c1-'));
  try {
    const run = 'fu-recovery-22894-c1';
    const result = await simCli(
      ['sim', 'world', 'run', 'supervisors', '--only', 'FU-RECOVERY-2BC9A9BF26A6F3EBA896-22894-C1', '--seed', '1', '--run-id', run],
      // source: #66201
      { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 },
    );
    expect(result.exitCode).toBe(0);
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', run, 'summary.json'), 'utf8'));
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict]))
      .toEqual([['FU-RECOVERY-2BC9A9BF26A6F3EBA896-22894-C1', 'pass']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
