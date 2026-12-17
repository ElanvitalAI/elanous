import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneRegisteredIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './GOAL-JUDGE-REVIEW-CORE-FOCUSED-PIN-PROOF.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('C1 E1 U1 · fixed core needs a passing named test on the reviewed head', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'focused-pin-'));
  roots.push(universeRoot);
  const scene = simWorldScenarios[0]!;
  expect(sceneRegisteredIn('supervisors', scene.id)).toBe(true);
  for (const engine of ['legacy', 'graph'] as const) {
    const result = await scene.run({ universeRoot, engine, seed: 1, world: 'supervisors', scenarioId: scene.id,
      recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0]);
    expect(result).toEqual({ ok: true });
  }
}, 60_000);
