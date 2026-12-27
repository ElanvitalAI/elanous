import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('the registered desktop promise walk passes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-promise-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', seed: 1, engine: 'legacy', only: 'PROMISE-KEPT-CHAT-OPENS-EVERY-SCREEN', stateRoot: root, runId: 'chat-promise', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
