import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF.js';

const expected = JSON.parse(readFileSync(new URL('../../worlds/expect/supervisors/GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF.json', import.meta.url), 'utf8'));
for (const scene of simWorldScenarios) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'arg-variant-ab-proof-'));
  try {
    expect(expected.entries[`supervisors/${scene.id}`]?.expect).toBe('green');
    const recorder = { event: () => {} };
    expect(await scene.run({ universeRoot, seed: 1, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
