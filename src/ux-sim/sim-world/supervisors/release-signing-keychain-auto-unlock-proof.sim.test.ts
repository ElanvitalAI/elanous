import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './release-signing-keychain-auto-unlock-proof.js';

test.each([1, 2])('synthetic release entrypoint, seed %i', async seed => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'keychain-proof-'));
  try {
    const ctx = { seed, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
