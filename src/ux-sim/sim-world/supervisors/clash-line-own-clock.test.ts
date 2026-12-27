import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-line-own-clock.js';

test('the line of clashes has its own clock', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-line-'));
  try {
    const out = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never); // not-policy: one fixture seed
    expect(out).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000); // not-policy: three small Git graphs on a shared check server
