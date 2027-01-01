import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-land-repair-66506-proof.js';

test('the witnessed repair and main-red filtering work together', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-66506-'));
  try {
    const ctx = { universeRoot, seed: 1, random: Math.random, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
// source: #66506 — the existing recovery scenes use the same allowance on a busy host.
}, 60_000);
