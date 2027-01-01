import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1, 2]) {
  test(`browser/CHAT-AT-PICKS-A-BOT seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'chat-at-bot-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'browser', seed, engine: 'legacy', only: 'CHAT-AT-PICKS-A-BOT', runDir,
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser/chat-at-picks-a-bot.json'),
        expectBaseFile: null,
      });
      expect(result.rows.map(({ actual, verdict, diffFirstLine }) => ({ actual, verdict, diffFirstLine }))).toEqual([
        { actual: 'pass', verdict: 'pass', diffFirstLine: null },
      ]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 180_000);
}
