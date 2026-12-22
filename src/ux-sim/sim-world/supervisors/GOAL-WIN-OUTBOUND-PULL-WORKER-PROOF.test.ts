import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as lifecycle } from './win-pull-lifecycle.js';
import { simWorldScenarios } from './GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of [...simWorldScenarios, ...lifecycle]) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-worker-'));
  try {
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
