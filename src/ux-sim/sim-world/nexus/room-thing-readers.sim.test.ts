import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('the sim run entry point executes the room reader scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'room-thing-readers-cli-'));
  try {
    // CLI time bound follows the simCli regression test in daily-regression/pack.test.ts.
    const result = await simCli(['sim', 'run', 'nexus/ROOM-THING-READERS', '--seeds', '1'], {
      mode: 'spawn', stateRoot: join(root, 'state'), injectTestFlag: false, allowPaths: [['sim', 'run']], env: { XDG_CACHE_HOME: root }, timeoutMs: 60_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/GREEN nexus:nexus\/ROOM-THING-READERS · 1 scene × 1 seed \(both\) · pass 1\/1/);
    expect(result.stderr).toMatch(/PASS ROOM-THING-READERS seed 1 legacy=pass graph=pass/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000); // Same outer timeout as daily-regression/pack.test.ts.
