import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CUT-BODY-GOES-ON-PROOF.js';

test('a cut body is followed by another brain that starts from its files', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'cut-body-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
