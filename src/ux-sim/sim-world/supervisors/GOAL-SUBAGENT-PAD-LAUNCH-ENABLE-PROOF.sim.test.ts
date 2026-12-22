import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SUBAGENT-PAD-LAUNCH-ENABLE-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'pad-launch-'));
  try {
    const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/subagent-pad-launch.json'), 'utf8'));
    expect(expected.entries[`supervisors/${scene.id}`].expect).toBe('green');
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
