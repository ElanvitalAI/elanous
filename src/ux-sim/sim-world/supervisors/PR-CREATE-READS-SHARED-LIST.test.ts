import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PR-CREATE-READS-SHARED-LIST.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'pr-create-'));
  try {
    expect(await scene.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
