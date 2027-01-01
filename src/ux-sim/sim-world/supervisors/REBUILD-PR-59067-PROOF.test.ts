import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REBUILD-PR-59067-PROOF.js';

test('PR #59067 recovery regression and existing HEAL boundaries', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rebuild-pr-59067-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 59067, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
