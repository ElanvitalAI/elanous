import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MISSION-PR-PRELAND-CHECK-BATCH-LAND-PROOF.js';

test('mission pre-land check and landing window through the live queue and graph entry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-preland-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
