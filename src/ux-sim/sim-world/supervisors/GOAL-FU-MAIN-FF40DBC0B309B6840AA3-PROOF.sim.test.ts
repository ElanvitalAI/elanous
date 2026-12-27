import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('recovery proof passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'recovery-world-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'GOAL-FU-MAIN-FF40DBC0B309B6840AA3-PROOF';
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 2,
      engine: 'both',
      only: id,
      expectBaseFile: null,
      runId: id,
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'expect/supervisors/GOAL-FU-MAIN-FF40DBC0B309B6840AA3-PROOF.json'),
      isolate: 'inline',
    });
    expect(result.scenarios.map((s) => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180000);
