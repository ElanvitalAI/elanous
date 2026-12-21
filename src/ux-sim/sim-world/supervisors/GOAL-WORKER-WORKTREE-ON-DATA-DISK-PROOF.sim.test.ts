import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-WORKER-WORKTREE-ON-DATA-DISK-PROOF.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const universeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'data-disk-scene-')));
    try {
      const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 30_000);
}
