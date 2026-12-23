import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('Stop in the chat ends a turn whose command is running, from this app and from an older one', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'chat-stop-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'CHAT-STOP-REALLY-STOPS', stateRoot, runId: 'chat-stop', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/CHAT-STOP-REALLY-STOPS.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
