import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './pregate-ratchet-per-test-timeout.js';

test('gate-host pack registers PREGATE-RATCHET-PER-TEST-TIMEOUT as green', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/gate-host/pregate-ratchet-per-test-timeout.yaml', 'utf8')) as {
    world: string;
    scenarios: { id: string; module: string }[];
  };
  expect(pack.world).toBe('gate-host');
  expect(pack.scenarios).toEqual([
    { id: 'PREGATE-RATCHET-PER-TEST-TIMEOUT', module: 'src/ux-sim/sim-world/gate-host/pregate-ratchet-per-test-timeout.ts' },
  ]);
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/gate-host/pregate-ratchet-per-test-timeout.json', 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['gate-host/PREGATE-RATCHET-PER-TEST-TIMEOUT']?.expect).toBe('green');
  expect(simWorldScenarios.map((scenario) => scenario.id)).toEqual(['PREGATE-RATCHET-PER-TEST-TIMEOUT']);
});

test('gate-host/PREGATE-RATCHET-PER-TEST-TIMEOUT passes in an isolated test universe across three seeds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-ratchet-timeout-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await simCli(
        ['--config-dir', dir, 'sim', 'world', 'run', 'gate-host', '--only', 'PREGATE-RATCHET-PER-TEST-TIMEOUT', '--seed', String(seed), '--run-id', `PREGATE-RATCHET-PER-TEST-TIMEOUT-${seed}`],
        { mode: 'spawn', stateRoot: dir, configRoot: dir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 },
      );
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('PREGATE-RATCHET-PER-TEST-TIMEOUT');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);
