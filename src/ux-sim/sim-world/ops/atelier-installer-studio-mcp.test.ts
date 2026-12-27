import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { resolveDupScenes } from '../pack-dup-resolve.js';
import type { SimWorldScenarioContext } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { loadDesktopAtelierScenario, simWorldScenarios as opsScenarios } from './atelier-installer-studio-mcp.js';

describe('ops/ATELIER-INSTALLER-STUDIO-MCP registration', () => {
  test('resolves ops/ATELIER-INSTALLER-STUDIO-MCP via case-exact ops pack shard sharing the desktop proof', async () => {
    const opsPackFiles = readdirSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', 'ops'));
    expect(opsPackFiles).toContain('ATELIER-INSTALLER-STUDIO-MCP.yaml');

    const packYaml = parseYaml(
      readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', 'ops', 'ATELIER-INSTALLER-STUDIO-MCP.yaml'), 'utf8'),
    ) as { schema?: number; world?: string; scenarios?: Array<{ id?: string; module?: string }> };
    expect(packYaml).toEqual({
      schema: 1,
      world: 'ops',
      scenarios: [{
        id: 'ATELIER-INSTALLER-STUDIO-MCP-OPS',
        module: 'src/ux-sim/sim-world/ops/atelier-installer-studio-mcp.ts',
      }],
    });

    const expectShard = JSON.parse(
      readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect', 'ops', 'atelier-installer-studio-mcp.json'), 'utf8'),
    ) as { schema?: number; entries?: Record<string, { expect?: string; greenSince?: string }> };
    expect(expectShard.schema).toBe(1);
    expect(expectShard.entries?.['ops/ATELIER-INSTALLER-STUDIO-MCP-OPS']).toMatchObject({
      expect: 'green',
      greenSince: '2026-12-18 ATELIER-INSTALLER-STUDIO-MCP',
    });

    const ref = resolveSimKitPackRef('ops/ATELIER-INSTALLER-STUDIO-MCP');
    expect(ref).toEqual({
      ref: 'ops/ATELIER-INSTALLER-STUDIO-MCP',
      world: 'ops',
      scenes: ['ATELIER-INSTALLER-STUDIO-MCP-OPS'],
      kind: 'shard',
    });

    expect(opsScenarios.map((s) => s.id)).toEqual(['ATELIER-INSTALLER-STUDIO-MCP-OPS']);
    const desktopScenario = await loadDesktopAtelierScenario();
    expect(desktopScenario.id).toBe('ATELIER-INSTALLER-STUDIO-MCP');
    expect(opsScenarios[0]?.title).toBe(desktopScenario.title);
  });

  test(
    'does not collide with desktop/ATELIER-INSTALLER-STUDIO-MCP in sim-pack owner checks',
    () => {
      const changed = new Set([
        resolve(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs/ops/ATELIER-INSTALLER-STUDIO-MCP.yaml'),
        resolve(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect/ops/atelier-installer-studio-mcp.json'),
        resolve(import.meta.dir, 'atelier-installer-studio-mcp.ts'),
        resolve(import.meta.dir, '../desktop/atelier-installer-studio-mcp.ts'),
      ]);
      expect(resolveDupScenes(DEFAULT_SIM_WORLD_PACK_ROOT, changed)).toEqual([]);
    },
    30_000, // 출처: #47692 resolveDupScenes scans all packs and exceeds bun 5s default
  );

  test(
    'executes ATELIER-INSTALLER-STUDIO-MCP-OPS run(ctx) end-to-end and returns ok: true',
    async () => {
      const scenario = opsScenarios[0];
      expect(scenario).toBeDefined();
      const universeRoot = mkdtempSync(join(tmpdir(), 'ops-atelier-mcp-'));
      const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
      try {
        const ctx: SimWorldScenarioContext = {
          world: 'ops',
          scenarioId: 'ATELIER-INSTALLER-STUDIO-MCP-OPS',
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
        expect(events).toEqual([
          expect.objectContaining({
            kind: 'desktop.atelier-installer-studio-mcp.proof',
            data: expect.objectContaining({
              serverKey: 'elanous-studio',
              owner: 'atelier',
              restoredExact: true,
            }),
          }),
        ]);
      } finally {
        rmSync(universeRoot, { recursive: true, force: true });
      }
    },
    30_000, // 출처: #47692 builds Atelier main, stages resources, and runs MCP handshake
  );
});
