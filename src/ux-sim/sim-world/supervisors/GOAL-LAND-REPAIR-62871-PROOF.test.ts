import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62871-PROOF.js';

test('app hooks and wait-line guard pass together', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-62871-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 62871 } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('app hooks and wait-line guard pass in two isolated workers concurrently', async () => {
  const firstRoot = mkdtempSync(join(tmpdir(), 'repair-62871-first-'));
  const secondRoot = mkdtempSync(join(tmpdir(), 'repair-62871-second-'));
  try {
    const results = await Promise.all([
      simWorldScenarios[0]!.run({ universeRoot: firstRoot, seed: 62871 } as never),
      simWorldScenarios[0]!.run({ universeRoot: secondRoot, seed: 62871 } as never),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
  } finally {
    rmSync(firstRoot, { recursive: true, force: true });
    rmSync(secondRoot, { recursive: true, force: true });
  }
});
