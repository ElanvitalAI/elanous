import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenarioContext } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios } from './HETERO-BODY-DOOR-GROK-SUBAGENT.js';

test('only supervisors owns the Grok and subagent scene and a capped Grok dispatches once to Codex', async () => {
  const id = 'HETERO-BODY-DOOR-GROK-SUBAGENT';
  const owners = ['ops', 'supervisors'].filter(world =>
    loadSimWorldPack(world, DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id));
  expect(owners).toEqual(['supervisors']);
  const scenario = simWorldScenarios.find(row => row.id === id)!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-body-doors-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event(kind: string, data: unknown) {
      if (kind === 'hetero-body-door') events.push(data);
    } } } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{
      grok: 'mission', subagent: 'subagent', cappedNext: 'codex',
      dispatched: ['mission:grok', 'subagent:subagent'], fallback: ['mission:codex'],
    }]);
    const broken = { ...ctx, seed: 1, recorder: { event() { throw new Error('C1 live-run check threw'); } } } as unknown as SimWorldScenarioContext;
    await expect(scenario.run(broken)).rejects.toThrow('C1 live-run check threw');
    events.length = 0;
    expect(await scenario.run({ ...ctx, seed: 1 })).toEqual({ ok: true });
    expect(events).toEqual([{
      grok: 'mission', subagent: 'subagent', cappedNext: 'codex',
      dispatched: ['mission:grok', 'subagent:subagent'], fallback: ['mission:codex'],
    }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
