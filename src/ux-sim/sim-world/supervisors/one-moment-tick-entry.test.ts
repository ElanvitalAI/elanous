import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('the guardian tick scene passes through the simulation entrypoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'one-moment-entry-'));
  try {
    const result = await simCli(['sim', 'world', 'run', 'supervisors', '--only', 'ONE-MOMENT-FROM-THE-TICK',
      '--engine', 'legacy', '--seed', '1', '--run-id', 'tick-proof'],
    { mode: 'spawn', stateRoot: root, allowPaths: [['sim', 'world', 'run']] });
    expect(result.exitCode).toBe(0);
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', 'tick-proof', 'summary.json'), 'utf8'));
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map((row: { verdict: string }) => row.verdict)).toEqual(['pass']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
