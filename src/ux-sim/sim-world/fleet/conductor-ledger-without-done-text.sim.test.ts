import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './conductor-ledger-without-done-text.js';

test('fleet/CONDUCTOR-LEDGER-WITHOUT-DONE-TEXT walks the shipped ledger entry', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'conductor-ledger-without-done-text-'));
  try {
    const ctx = { universeRoot, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
