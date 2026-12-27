import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) test(`two windows that write in one chat at once get two whole answers in order (seed ${seed})`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'chat-order-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'CHAT-ONE-ANSWER-AT-A-TIME', stateRoot, runId: 'chat-order', engine: 'legacy', seed, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/CHAT-ONE-ANSWER-AT-A-TIME.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
