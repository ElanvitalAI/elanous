import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SPOT-RELAY-KIT-POSTLAND-CORE-PROOF.js';

const scene = simWorldScenarios[0]!;
for (const seed of [1, 2]) test(`supervisors/${scene.id} seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'relay-proof-'));
  try {
    expect(await scene.run({ seed, universeRoot, recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 90_000); // Multiple isolated CLI boots per seed.
