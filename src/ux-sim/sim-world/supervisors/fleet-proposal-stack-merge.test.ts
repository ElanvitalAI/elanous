import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fleet-proposal-stack-merge.js';
import { simWorldScenarios as landing } from '../enterprise/fleet-proposal-close-on-parent-land.js';

for (const scene of [...simWorldScenarios, ...landing]) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'stack-merge-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
