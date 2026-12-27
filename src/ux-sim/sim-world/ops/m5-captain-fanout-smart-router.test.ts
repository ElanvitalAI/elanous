import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { resolveDupScenes } from '../pack-dup-resolve.js';
import type { SimWorldScenarioContext } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { loadElanOrganCaptainFanoutScenario, simWorldScenarios as opsScenarios } from './m5-captain-fanout-smart-router.js';

describe('ops/M5-CAPTAIN-FANOUT-SMART-ROUTER registration', () => {
  test('resolves ops/M5-CAPTAIN-FANOUT-SMART-ROUTER via ops pack shard sharing the elan-organ proof', async () => {
    const opsPackFiles = readdirSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', 'ops'));
    expect(opsPackFiles).toContain('M5-CAPTAIN-FANOUT-SMART-ROUTER.yaml');

    const packYaml = parseYaml(
      readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', 'ops', 'M5-CAPTAIN-FANOUT-SMART-ROUTER.yaml'), 'utf8'),
    ) as { schema?: number; world?: string; scenarios?: Array<{ id?: string; module?: string }> };
    expect(packYaml).toEqual({
      schema: 1,
      world: 'ops',
      scenarios: [{
        id: 'M5-CAPTAIN-FANOUT-SMART-ROUTER-OPS',
        module: 'src/ux-sim/sim-world/ops/m5-captain-fanout-smart-router.ts',
      }],
    });

    const expectShard = JSON.parse(
      readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect', 'ops', 'm5-captain-fanout-smart-router.json'), 'utf8'),
    ) as { schema?: number; entries?: Record<string, { expect?: string; greenSince?: string }> };
    expect(expectShard.schema).toBe(1);
    expect(expectShard.entries?.['ops/M5-CAPTAIN-FANOUT-SMART-ROUTER-OPS']).toMatchObject({
      expect: 'green',
      greenSince: '2026-12-22 M5-CAPTAIN-FANOUT-SMART-ROUTER',
    });

    const ref = resolveSimKitPackRef('ops/M5-CAPTAIN-FANOUT-SMART-ROUTER');
    expect(ref).toEqual({
      ref: 'ops/M5-CAPTAIN-FANOUT-SMART-ROUTER',
      world: 'ops',
      scenes: ['M5-CAPTAIN-FANOUT-SMART-ROUTER-OPS'],
      kind: 'shard',
    });

    expect(opsScenarios.map((s) => s.id)).toEqual(['M5-CAPTAIN-FANOUT-SMART-ROUTER-OPS']);
    const elanOrganScenario = await loadElanOrganCaptainFanoutScenario();
    expect(elanOrganScenario.id).toBe('M5-CAPTAIN-FANOUT-SMART-ROUTER');
  });

  test(
    'does not collide with elan-organ/M5-CAPTAIN-FANOUT-SMART-ROUTER in sim-pack owner checks',
    () => {
      const changed = new Set([
        resolve(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs/ops/M5-CAPTAIN-FANOUT-SMART-ROUTER.yaml'),
        resolve(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect/ops/m5-captain-fanout-smart-router.json'),
        resolve(import.meta.dir, 'm5-captain-fanout-smart-router.ts'),
        resolve(import.meta.dir, '../elan-organ/m5-captain-fanout.ts'),
      ]);
      expect(resolveDupScenes(DEFAULT_SIM_WORLD_PACK_ROOT, changed)).toEqual([]);
    },
    30_000,
  );

  test('executes M5-CAPTAIN-FANOUT-SMART-ROUTER-OPS run(ctx) and records five placement rows with router reasons', async () => {
    const scenario = opsScenarios[0];
    expect(scenario).toBeDefined();
    const universeRoot = mkdtempSync(join(tmpdir(), 'ops-m5-captain-'));
    const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
    try {
      const ctx: SimWorldScenarioContext = {
        world: 'ops',
        scenarioId: 'M5-CAPTAIN-FANOUT-SMART-ROUTER-OPS',
        seed: 1,
        engine: 'legacy',
        universeRoot,
        recorder: {
          event(kind: string, data?: Readonly<Record<string, unknown>>) {
            events.push({ kind, data });
          },
        } as unknown as SimWorldScenarioContext['recorder'],
        random: () => 0.5,
        readProduct: () => { throw new Error('Unexpected product read'); },
        device(id: string) {
          throw new Error(`unexpected device request: ${id}`);
        },
      };
      const outcome = await scenario!.run(ctx);
      expect(outcome).toEqual({ ok: true });
      const receipt = events.find((e) => e.kind === 'captain.receipt');
      expect(receipt).toBeDefined();
      const rows = receipt!.data?.rows as Array<{ reason?: string; route?: string; host?: string }> | undefined;
      expect(rows).toHaveLength(5);
      for (const row of rows ?? []) {
        expect(typeof row.reason).toBe('string');
        expect(row.reason!.length).toBeGreaterThan(0);
      }
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
});
