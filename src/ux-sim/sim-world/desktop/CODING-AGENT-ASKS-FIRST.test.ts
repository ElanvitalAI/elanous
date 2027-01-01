import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('A coding AI starts from the chat only after one question', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'coding-asks-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'CODING-AGENT-ASKS-FIRST', stateRoot, runId: 'coding-asks', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/CODING-AGENT-ASKS-FIRST.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
