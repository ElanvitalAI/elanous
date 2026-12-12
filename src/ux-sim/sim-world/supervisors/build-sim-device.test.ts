import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const PACK_ROOT = join(import.meta.dir, '..', '..', 'worlds');

test('BUILD-SIM-DEVICE constructs a policy device and rejects malformed legacy extensions across both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'two-tier-device-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot: PACK_ROOT, only: 'BUILD-SIM-DEVICE', seed, engine: 'both',
        expectFile: join(PACK_ROOT, 'expect', 'supervisors', 'build-sim-device.json'),
        expectBaseFile: null, runDir: join(root, `s${seed}`),
      });
      expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
        'legacy:pass:pass', 'graph:pass:pass',
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
