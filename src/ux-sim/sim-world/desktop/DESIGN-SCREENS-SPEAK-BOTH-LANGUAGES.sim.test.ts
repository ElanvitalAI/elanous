import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('registered design language scene passes with two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'design-languages-'));
  try {
    for (const seed of [1, 42]) {
      const run = `design-languages-${seed}`;
      const result = await simCli(['sim', 'world', 'run', 'desktop', '--only', 'DESIGN-SCREENS-SPEAK-BOTH-LANGUAGES', '--seed', String(seed), '--run-id', run],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 });
      expect(result.exitCode).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', run, 'summary.json'), 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((r: { scenario: string; verdict: string }) => [r.scenario, r.verdict])).toEqual([['DESIGN-SCREENS-SPEAK-BOTH-LANGUAGES', 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
