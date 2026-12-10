import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';

test('gate-host shard registers the scene and green expectation', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/gate-host/pregate-promise-load-inside-try.yaml', 'utf8'));
  expect(pack.world).toBe('gate-host');
  expect(pack.scenarios).toEqual([{ id: 'PREGATE-PROMISE-LOAD-INSIDE-TRY', module: 'src/ux-sim/sim-world/gate-host/pregate-promise-load-inside-try.ts' }]);
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/gate-host/pregate-promise-load-inside-try.json', 'utf8'));
  expect(table.entries['gate-host/PREGATE-PROMISE-LOAD-INSIDE-TRY'].expect).toBe('green');
});

test('missing checker is warning-only and plan remains read-only in three test universes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-promise-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await simCli(
        ['--test', dir, '--config-dir', dir, 'sim', 'world', 'run', 'gate-host', '--only', 'PREGATE-PROMISE-LOAD-INSIDE-TRY', '--seed', String(seed), '--run-id', `PREGATE-PROMISE-LOAD-INSIDE-TRY-${seed}`],
        { mode: 'spawn', stateRoot: dir, configRoot: dir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 },
      );
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('PREGATE-PROMISE-LOAD-INSIDE-TRY');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 180_000);
