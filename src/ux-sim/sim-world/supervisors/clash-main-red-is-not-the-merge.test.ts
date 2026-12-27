import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-main-red-is-not-the-merge.js';

test('main reds are distinguished from merge reds through the shipped solver', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-main-red-'));
  try {
    const out = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never);
    expect(out).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 600_000);
