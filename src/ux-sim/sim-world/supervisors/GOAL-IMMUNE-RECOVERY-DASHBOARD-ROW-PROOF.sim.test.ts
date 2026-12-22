import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-IMMUNE-RECOVERY-DASHBOARD-ROW-PROOF.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recovery-row-'));
  try {
    expect(await scene.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
