import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test.each(['legacy', 'graph'] as const)('A command that only computes runs without a question (%s)', async (engine) => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'harmless-commands-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'HARMLESS-COMMANDS-DO-NOT-ASK', stateRoot, runId: 'harmless-commands', engine, seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/HARMLESS-COMMANDS-DO-NOT-ASK.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
