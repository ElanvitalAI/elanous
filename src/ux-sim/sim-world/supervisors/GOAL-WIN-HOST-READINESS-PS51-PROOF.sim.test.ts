import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-WIN-HOST-READINESS-PS51-PROOF.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'win-readiness-'));
  try {
    const ctx = { universeRoot, seed: 7, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
