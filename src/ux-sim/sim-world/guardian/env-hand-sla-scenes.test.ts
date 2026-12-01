// Focused sim-world verification for GUARDIAN-HAND-SLA-ENV (seeds 1–5 × legacy & graph engines + replay equality).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import { seededRandom } from '../fed-org/model.js';
import type { SimWorldScenarioContext } from '../types.js';
import { envHandSlaScenarios } from './env-hand-sla-scenes.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  resetGuardianDef();
});

function makeCtx(seed: number, engine: 'legacy' | 'graph') {
  const universeRoot = mkdtempSync(join(tmpdir(), `guardian-env-sla-${engine}-`));
  roots.push(universeRoot);
  const events: { kind: string; data: unknown }[] = [];
  const recorder = { event: (kind: string, data: unknown) => { events.push({ kind, data }); } };
  const ctx = {
    world: 'guardian',
    scenarioId: 'GRD-HAND-SLA-ENV',
    seed,
    engine,
    universeRoot,
    recorder,
    device: () => { throw new Error('no device needed'); },
    random: seededRandom(seed),
  } as unknown as SimWorldScenarioContext;
  return { ctx, events };
}

describe('GUARDIAN-HAND-SLA-ENV sim world (seeds 1–5 · legacy & graph)', () => {
  const scenario = envHandSlaScenarios[0]!;
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      test(`${scenario.id} [${engine}] seed ${seed} → green (0 OP beacon, ≤10m)`, async () => {
        const { ctx, events } = makeCtx(seed, engine);
        expect(await scenario.run(ctx)).toEqual({ ok: true });
        expect(events).toHaveLength(1);
        const data = events[0]!.data as { beaconCards: number; opMailCount: number; maxDirectWait: number; maxHandoffWait: number };
        expect(data.beaconCards).toBe(0);
        expect(data.opMailCount).toBe(0);
        expect(data.maxDirectWait).toBeLessThanOrEqual(10);
        expect(data.maxHandoffWait).toBeLessThanOrEqual(10);
      });
    }
  }

  test('seed 3 replay equality holds on both legacy and graph engines', async () => {
    for (const engine of ['legacy', 'graph'] as const) {
      const a = makeCtx(3, engine);
      const b = makeCtx(3, engine);
      expect(await scenario.run(a.ctx)).toEqual({ ok: true });
      expect(await scenario.run(b.ctx)).toEqual({ ok: true });
      expect(JSON.stringify(b.events)).toBe(JSON.stringify(a.events));
    }
  });
});
