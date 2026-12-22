import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './SIGN-CACHE-SCENE-NAMES.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'sign-cache-'));
  try {
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
