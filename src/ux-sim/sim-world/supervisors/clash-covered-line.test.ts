import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-covered-line.js';

test('between two opposite refusals another brain says once whether the joined line covers the lost one', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-covered-'));
  try {
    const out = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never); // not-policy: one fixture seed
    expect(out).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 600_000); // not-policy: three small Git graphs with their tests on a shared check server
