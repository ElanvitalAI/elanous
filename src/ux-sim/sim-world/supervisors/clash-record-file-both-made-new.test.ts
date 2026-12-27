import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-record-file-both-made-new.js';

test('add/add records retain everything except main-won metadata and scenario titles', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-record-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
