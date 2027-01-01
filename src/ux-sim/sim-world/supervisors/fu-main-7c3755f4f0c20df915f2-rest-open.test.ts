import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the registered supervisor scene runs the PTY WAL visibility regression', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pty-wal-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'FU-MAIN-7C3755F4F0C20DF915F2-REST-OPEN',
      seed: 1,
      engine: 'legacy',
      runId: 'proof',
      stateRoot: root,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/supervisors/fu-main-a74cf4b098bd723a2514-rest-open.test.ts
}, 150_000);
