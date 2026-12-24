// GUARDIAN-BRAIN-ROUTER sim scenes under bun test (seeds 1-3 x legacy/graph). Expected values are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seededRandom } from '../fed-org/model.js';
import type { SimWorldScenarioContext } from '../types.js';
import { brainDoorScenarios } from './brain-door-scenes.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const IDS = ['BRAIN-DOOR-AGY-SIGNIN', 'BRAIN-DOOR-CLAUDE-QUOTA', 'BRAIN-DOOR-PAID-IN-BUDGET', 'BRAIN-DOOR-OVERLOAD-REROUTE', 'BRAIN-DOOR-BUDGET-OUT-CARD', 'BRAIN-DOOR-PERMANENT-CAPSULE-SCOPE', 'BRAIN-FAULT-IS-READ-FROM-THE-CALL'];

describe('GUARDIAN-BRAIN-ROUTER sim scenes', () => {
  test('the scene list is literal', () => {
    expect(brainDoorScenarios.map((s) => s.id)).toEqual(IDS);
  });

  test('BRAIN-DOOR-* · seeds 1-3 x legacy/graph green', async () => {
    const out: string[] = [];
    for (const scene of brainDoorScenarios) {
      for (const engine of ['legacy', 'graph'] as const) {
        for (const seed of [1, 2, 3]) {
          const universeRoot = mkdtempSync(join(tmpdir(), `brain-door-${scene.id}-`));
          roots.push(universeRoot);
          const ctx = {
            world: 'guardian', scenarioId: scene.id, seed, engine, universeRoot,
            recorder: { event: () => {}, step: () => {} },
            random: seededRandom(seed * 2 + (engine === 'graph' ? 1 : 0)),
            device: () => { throw new Error('no external device'); },
          } as unknown as SimWorldScenarioContext;
          const r = await scene.run(ctx);
          out.push(`${scene.id} ${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason}`}`);
        }
      }
    }
    expect(out).toEqual(IDS.flatMap((id) => ['legacy', 'graph'].flatMap((e) => [1, 2, 3].map((s) => `${id} ${e}/${s} green`))));
  }, 60_000);
});
