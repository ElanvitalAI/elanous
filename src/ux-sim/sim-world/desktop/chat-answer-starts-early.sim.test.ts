import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './chat-answer-starts-early.js';

test('the answer begins with the look-outside decision, and nothing of it is seen before', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chat-early-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot: home, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(home, { recursive: true, force: true }); }
});
