import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('LAND-REPAIR-50873-REST-REMAINING runs the real rail install path for SIGTERM and SIGKILL', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-50873-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      only: 'LAND-REPAIR-50873-REST-REMAINING',
      seed: 1,
      engine: 'both',
      stateRoot: parent,
      runId: 'LAND-REPAIR-50873-REST-REMAINING-test',
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(summary.ok).toBe(true);
    expect(summary.counts.pass).toBe(2);
    expect(summary.counts.xfail).toBe(0);
    expect(summary.scenarios.every(row => row.verdict === 'pass')).toBe(true);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
