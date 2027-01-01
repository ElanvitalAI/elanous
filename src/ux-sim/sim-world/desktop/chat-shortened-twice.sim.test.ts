import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('desktop/CHAT-SHORTENED-TWICE', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'shortened-twice-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', only: 'CHAT-SHORTENED-TWICE', stateRoot, runId: 'shortened-twice', engine: 'legacy', seed: 1, isolate: 'inline', expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/chat-shortened-twice.json') });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
