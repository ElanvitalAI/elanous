import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-PREGATE-RECEIPT-HOST-DISAGREE-PROOF.js';

for (const seed of [1, 2]) test(`focused conflict and recovery, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'pregate-disagree-'));
  try {
    const ctx = { seed, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
