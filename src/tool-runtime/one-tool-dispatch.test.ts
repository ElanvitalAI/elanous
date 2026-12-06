// ONE-TOOL-DISPATCH (WORKER-UNIFY §2-4) — the door's unknown gate · registry runtime deps · the ONE-DISPATCH-* scenes.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from '../ux-sim/sim-world/toolbatch/one-tool-dispatch.js';
import { _unregisterToolRuntimeForTest, dispatchThroughToolDoor, isRegistryKnownTool, registerToolRuntime, registryRuntimeDeps, unknownToolError } from './registry.js';

describe('door unknown gate', () => {
  test('table hit runs; a miss goes to the fallback; no fallback = the one unknown-tool answer', async () => {
    const table = new Map([['A', async () => 'a']]);
    expect(await dispatchThroughToolDoor({ scope: 's', surface: 'tui', table, args: {}, name: 'A' })).toBe('a');
    expect(await dispatchThroughToolDoor({ scope: 's', surface: 'tui', table, args: {}, name: 'Zzz', fallback: async () => 'fb' })).toBe('fb');
    expect(await dispatchThroughToolDoor({ scope: 's', surface: 'tui', table, args: {}, name: 'Zzz', exposedToolNames: ['A', 'B'] }))
      .toEqual({ error: "Tool 'Zzz' not available in s — exposed tools: A, B.", code: 'UNKNOWN_TOOL', tool: 'Zzz' });
    expect(isRegistryKnownTool('Read')).toBe(true); // native catalog (aliases resolve)
    expect(isRegistryKnownTool('Zzz_no_such')).toBe(false);
  });
  test('unknownToolError caps the exposed list', () => {
    const many = Array.from({ length: 45 }, (_, i) => `T${i}`);
    expect(unknownToolError('x', 'repl', many).error.endsWith('T39, ….')).toBe(true);
    expect(unknownToolError('x', 'repl').error).toBe("Tool 'x' not available in repl.");
  });
  test('registryRuntimeDeps runs a registered runtime with the surface and the live signal', async () => {
    const seen: unknown[] = [];
    registerToolRuntime({ id: 'OneDispatchDepsProbe', spec: { name: 'OneDispatchDepsProbe' } as never,
      async run(_req: unknown, ctx: { surface: string; signal?: AbortSignal }) { seen.push([ctx.surface, ctx.signal?.aborted]); return { ok: true } as never; } } as never);
    try {
      const ac = new AbortController();
      const deps = registryRuntimeDeps('chat', () => ac.signal);
      expect(deps.getToolRuntime('OneDispatchDepsProbe')?.id).toBe('OneDispatchDepsProbe');
      expect(deps.getToolRuntime('NopeNope')).toBeUndefined();
      await deps.dispatchToolRuntime('OneDispatchDepsProbe', {});
      expect(seen).toEqual([['chat', false]]);
    } finally { _unregisterToolRuntimeForTest('OneDispatchDepsProbe'); }
  });
});

describe('ONE-DISPATCH-* sim scenes', () => {
  const IDS = ['ONE-DISPATCH-SAME-HANDLER', 'ONE-DISPATCH-UNKNOWN', 'ONE-DISPATCH-HOOK-ONCE'];
  test('registered in the toolbatch pack · expected green', () => {
    const worlds = join(import.meta.dir, '../ux-sim/worlds');
    const pack = parseYaml(readFileSync(join(worlds, 'sim-world-toolbatch.yaml'), 'utf8')) as { scenarios: { id: string; module: string }[] };
    expect(pack.scenarios.filter((s) => s.module.endsWith('/one-tool-dispatch.ts')).map((s) => s.id)).toEqual(IDS);
    const table = JSON.parse(readFileSync(join(worlds, 'expect', 'toolbatch', 'one-tool-dispatch.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(IDS.map((id) => table.entries[`toolbatch/${id}`]?.expect)).toEqual(IDS.map(() => 'green'));
    expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  });
  for (const seed of [1, 2]) for (const engine of ['legacy', 'graph'] as const) {
    test(`seed ${seed} · ${engine}: all green`, async () => {
      const out: Record<string, unknown> = {};
      for (const scene of simWorldScenarios) {
        out[scene.id] = await scene.run({ world: 'toolbatch', scenarioId: scene.id, seed, engine, universeRoot: '/nonexistent',
          random: () => 0.5, recorder: { event: () => {} }, device: () => { throw new Error('no device'); } } as never);
      }
      expect(out).toEqual(Object.fromEntries(IDS.map((id) => [id, { ok: true }])));
    }, 60_000);
  }
});
