import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-IMMUNE-FAILURE-WEEKLY-RETRO-PROOF.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-retro-'));
  try {
    expect(await scene.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
