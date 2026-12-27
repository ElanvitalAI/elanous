import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
for (const seed of [1, 2]) test(`BOT-ONE-CONTRACT seed ${seed}`, async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'bot-contract-'));
  try {
    const summary = await runSimWorlds({ worldId: 'rooms', seed, engine: 'legacy', only: 'BOT-ONE-CONTRACT', stateRoot, isolate: 'inline', expectBaseFile: null, runId: `bot-${seed}` });
    expect(summary.scenarios).toEqual([expect.objectContaining({ verdict: 'pass', diffFirstLine: null })]);
  } finally { await rm(stateRoot, { recursive: true, force: true }); }
});
