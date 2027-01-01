import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('A picked bot answers as itself and a bot change loads only the new notes', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'chat-picks-'));
  try {
    const result = await runSimWorlds({
      worldId: 'pwa', only: 'CHAT-PICKS-A-BOT', stateRoot, runId: 'chat-picks-a-bot', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/pwa/chat-picks-a-bot.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
