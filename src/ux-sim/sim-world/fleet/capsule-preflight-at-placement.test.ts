import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './capsule-preflight-at-placement.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'capsule-preflight-'));
  try {
    const result = await scene.run({ universeRoot: dir, recorder: { step() {}, event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
