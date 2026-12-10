import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('browser-otp RELAY-SITE-BOUND scene passes through SimKit', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'browser-otp-relay-site-bound-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'browser-otp',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: 'RELAY-SITE-BOUND',
      seed: 1,
      engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser-otp/relay-site-bound.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
