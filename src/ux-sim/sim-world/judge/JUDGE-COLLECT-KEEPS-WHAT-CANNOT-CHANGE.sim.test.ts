import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneRegisteredIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './JUDGE-COLLECT-KEEPS-WHAT-CANNOT-CHANGE.js';

test('C1 C2 C3 E1 E2 U1: judge collection keeps only immutable answers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-collect-scene-'));
  try {
    const scene = simWorldScenarios[0]!;
    expect(sceneRegisteredIn('judge', scene.id)).toBe(true);
    for (const engine of ['legacy', 'graph'] as const) {
      const result = await scene.run({ universeRoot: root, engine, seed: 1, world: 'judge', scenarioId: scene.id,
        recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0]);
      expect(result).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
