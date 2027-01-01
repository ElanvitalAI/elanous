import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('prompt type proof runs the real PWA scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-prompt-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-MAIN-TYPES-28576005339A-PROOF',
      stateRoot: root, runId: 'bot-proof', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/supervisors/goal-main-types-28576005339a-proof.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
