import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('bot memory C4 runs the merged contract through both world engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'bot-memory-rest-c4-'));
  try {
    const result = await runSimWorlds({
      worldId: 'memory', only: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-C4',
      seed: 1, engine: 'both', runId: 'bot-memory-rest-c4-merge',
      stateRoot, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
