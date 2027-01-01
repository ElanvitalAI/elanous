import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1]) {
  test(`browser/CHAT-ADDS-AN-MCP-SERVER seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'chat-own-tools-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'browser', seed, engine: 'legacy', only: 'CHAT-ADDS-AN-MCP-SERVER', runDir,
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser/chat-adds-an-mcp-server.json'),
        expectBaseFile: null,
      });
      expect(result.rows.map(({ actual, verdict, diffFirstLine }) => ({ actual, verdict, diffFirstLine }))).toEqual([
        { actual: 'pass', verdict: 'pass', diffFirstLine: null },
      ]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 300_000);
}
