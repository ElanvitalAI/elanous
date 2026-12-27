import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-follow-up-on-the-server.js';

test('a red merge gets one small edit on the check server, and never one that asks less of a test', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-follow-up-'));
  try {
    const out = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never); // not-policy: one fixture seed
    expect(out).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 600_000); // not-policy: five small Git graphs with their tests on a shared check server
