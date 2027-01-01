import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './bot-memory-stays-with-its-bot-rest-c1.js';

test('bot history remains isolated across REST, reload, and ACP turns', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-memory-turn-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, seed: 1 } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
