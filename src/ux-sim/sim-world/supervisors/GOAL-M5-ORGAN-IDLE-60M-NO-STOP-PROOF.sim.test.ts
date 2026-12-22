import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-M5-ORGAN-IDLE-60M-NO-STOP-PROOF.js';

const expected = JSON.parse(readFileSync(new URL('../../worlds/expect/supervisors/GOAL-M5-ORGAN-IDLE-60M-NO-STOP-PROOF.json', import.meta.url), 'utf8'));
for (const scene of simWorldScenarios) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'organ-idle-proof-'));
  try {
    expect(expected.entries[`supervisors/${scene.id}`].expect).toBe('green');
    expect(await scene.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
