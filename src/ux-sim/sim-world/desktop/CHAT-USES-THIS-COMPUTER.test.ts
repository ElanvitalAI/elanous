import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('A chat asked to open a file of this computer knows that it can, and only for its owner', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'own-computer-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'CHAT-USES-THIS-COMPUTER', stateRoot, runId: 'own-computer', engine: 'both', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/CHAT-USES-THIS-COMPUTER.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null], ['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
