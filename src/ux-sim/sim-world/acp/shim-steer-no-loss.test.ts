import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test.each(['queued-error', 'urgent-error', 'empty-error', 'queued-success', 'carried-error'])(
  'shim steering at the real ACP entry point: %s', async scene => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'shim-steer-'));
    try {
      const result = await runSimWorlds({
        worldId: 'acp', only: `ACP-V1-SHIM-STEER-NO-LOSS-${scene}`, stateRoot,
        runId: `shim-steer-${scene}`, engine: 'both', seed: 1, isolate: 'inline',
        expectBaseFile: join(import.meta.dir, '../../worlds/expect/acp/shim-steer-no-loss.json'),
      });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
);
