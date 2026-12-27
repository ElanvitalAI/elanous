import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-own-tests-whoever-solved.js';

test('a red test of the branch is not pushed, whoever solved the merge', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-own-tests-'));
  try {
    const out = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never); // not-policy: one fixture seed
    expect(out).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 300_000); // not-policy: three small Git graphs on a shared check server
