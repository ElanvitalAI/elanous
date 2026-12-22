import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-EXT-AUTO-UPDATE-PROOF.js';

test('BROWSER-EXT-AUTO-UPDATE production startup and daily checks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'extension-update-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
