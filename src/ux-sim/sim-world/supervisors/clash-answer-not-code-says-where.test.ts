import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-answer-not-code-says-where.js';

test('the shipped clash solver names invalid answers and retries', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-answer-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
