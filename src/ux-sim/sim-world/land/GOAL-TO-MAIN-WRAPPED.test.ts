import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTestStateRoot } from '../../../nexus/paths.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-TO-MAIN-WRAPPED.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'goal-to-main-wrapped-'));
  setTestStateRoot(universeRoot);
  try {
    expect(await scene.run({ universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    setTestStateRoot(null);
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 300_000);
