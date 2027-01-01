import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CUT-BODY-GOES-ON-PROOF.js';

test('a cut body is followed by another brain that starts from its files', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'cut-body-'));
  const oldHead = process.env.ELANOUS_UNIVERSE_HEAD_SHA;
  const oldPatch = process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  process.env.ELANOUS_UNIVERSE_HEAD_SHA = 'deadbeef'.repeat(5);
  delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  try {
    const ctx = { universeRoot, recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (oldHead === undefined) delete process.env.ELANOUS_UNIVERSE_HEAD_SHA; else process.env.ELANOUS_UNIVERSE_HEAD_SHA = oldHead;
    if (oldPatch === undefined) delete process.env.ELANOUS_UNIVERSE_PATCH_HASH; else process.env.ELANOUS_UNIVERSE_PATCH_HASH = oldPatch;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
