import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('recovery and original fleet lead scenes pass on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fleet-lead-recovery-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const id of ['GOAL-FLEET-LEAD-ELAN-PROOF', 'FU-MAIN-289B1AD3321EE0DEBEED-REST-REMAINING']) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id,
        expectBaseFile: null, runId: id, stateRoot, packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
      expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
