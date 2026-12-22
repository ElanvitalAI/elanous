import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneRegisteredIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './GOAL-PR-FACTS-REPO-IDENTITY-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repo-identity-scene-'));
  try {
    expect(sceneRegisteredIn('supervisors', scene.id)).toBe(true);
    expect(await scene.run({ universeRoot, recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0])).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
