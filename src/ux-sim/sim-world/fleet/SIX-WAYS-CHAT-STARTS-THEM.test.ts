import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './SIX-WAYS-CHAT-STARTS-THEM.js';

test('chat starts read-only members, returns the debate and cancels them', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'chat-together-'));
  try {
    for (const seed of [1, 2]) {
      const result = await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as never);
      expect(result).toEqual({ ok: true });
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
