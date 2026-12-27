import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './repair-lane-hands-the-head.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-hand-'));
  try { expect(await scene.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
