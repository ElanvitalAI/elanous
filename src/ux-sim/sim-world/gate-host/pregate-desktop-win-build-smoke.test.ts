import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';

test('gate-host shard registers the scene and green expectation', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/gate-host/pregate-desktop-win-build-smoke.yaml', 'utf8'));
  expect(pack.world).toBe('gate-host');
  expect(pack.scenarios).toEqual([
    {
      id: 'PREGATE-DESKTOP-WIN-BUILD-SMOKE',
      module: 'src/ux-sim/sim-world/gate-host/pregate-desktop-win-build-smoke.ts',
    },
  ]);
  const table = JSON.parse(
    readFileSync('src/ux-sim/worlds/expect/gate-host/pregate-desktop-win-build-smoke.json', 'utf8'),
  );
  expect(table.entries['gate-host/PREGATE-DESKTOP-WIN-BUILD-SMOKE'].expect).toBe('green');
});

test('installer changes require dist:win success while unrelated changes retain main behavior in three test universes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-win-build-smoke-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await simCli(
        [
          '--config-dir',
          dir,
          'sim',
          'world',
          'run',
          'gate-host',
          '--only',
          'PREGATE-DESKTOP-WIN-BUILD-SMOKE',
          '--seed',
          String(seed),
          '--run-id',
          `PREGATE-DESKTOP-WIN-BUILD-SMOKE-${seed}`,
        ],
        { mode: 'spawn', stateRoot: dir, configRoot: dir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 },
      );
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('PREGATE-DESKTOP-WIN-BUILD-SMOKE');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);
