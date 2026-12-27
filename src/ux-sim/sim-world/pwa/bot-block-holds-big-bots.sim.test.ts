import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 42]) test(`BOT-BLOCK-HOLDS-BIG-BOTS seed ${seed}`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'bot-block-'));
  try {
    const result = await runSimWorlds({ worldId: 'pwa', only: 'BOT-BLOCK-HOLDS-BIG-BOTS', engine: 'legacy', seed, stateRoot, runId: `bot-block-${seed}`, isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
