import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-FU-MAIN-35FCA2FFA76383C8E2F2-PROOF';

test('registered individual-lane stub proof runs through the supervisors pack', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-35fca2-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({
      worldId: 'supervisors', only: id, seed: 1, engine: 'both', stateRoot,
      runId: id, packRoot, expectBaseFile: null,
      expectFile: join(packRoot, 'expect/supervisors/GOAL-FU-MAIN-35FCA2FFA76383C8E2F2-PROOF.json'),
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
