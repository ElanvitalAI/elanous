import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-server-reaches-brains.js';

test('a check server reaches the brains of HQ', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-brains-'));
  try {
    const out = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never); // not-policy: one fixture seed
    expect(out).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000); // not-policy: three small Git graphs on a shared check server
