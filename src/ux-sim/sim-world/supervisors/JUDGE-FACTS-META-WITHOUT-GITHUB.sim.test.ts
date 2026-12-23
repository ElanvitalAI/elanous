import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneRegisteredIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './JUDGE-FACTS-META-WITHOUT-GITHUB.js';

test('landing metadata survives GitHub refusal, but incomplete or moved heads remain unsigned', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-judge-meta-'));
  try {
    const scene = simWorldScenarios[0]!;
    expect(sceneRegisteredIn('supervisors', scene.id)).toBe(true);
    for (const engine of ['legacy', 'graph'] as const) {
      expect(await scene.run({ universeRoot, engine, seed: 1, world: 'supervisors', scenarioId: scene.id, recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0])).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
