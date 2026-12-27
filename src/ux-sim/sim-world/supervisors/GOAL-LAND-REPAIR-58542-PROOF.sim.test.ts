import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('registered land repair proof runs through the supervisor world', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-58542-'));
  try {
    const run = 'land-repair-58542';
    const result = await simCli(['sim', 'world', 'run', 'supervisors', '--only', 'GOAL-LAND-REPAIR-58542-PROOF', '--seed', '42', '--run-id', run],
      { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60000 });
    expect(result.exitCode).toBe(0);
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', run, 'summary.json'), 'utf8'));
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict]))
      .toEqual([['GOAL-LAND-REPAIR-58542-PROOF', 'pass']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90000);
