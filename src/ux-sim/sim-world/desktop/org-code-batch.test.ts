import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './org-code-batch.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'org-code-batch-'));
  try {
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
