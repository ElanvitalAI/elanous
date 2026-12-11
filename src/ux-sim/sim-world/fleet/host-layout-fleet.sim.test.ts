// HOST-LAYOUT-YAML S1 (HOST-LAYOUT-FLEET) — direct and through the sim-world kernel on both engines.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './host-layout-fleet.js';

describe('HOST-LAYOUT-FLEET', () => {
  test('direct: moved layout → one root · shipped layout → today · escape refused', async () => {
    const steps: string[] = []; const events: { name: string; data: Record<string, unknown> }[] = [];
    const ctx = { seed: 1, universeRoot: tmpdir(), recorder: { step: (n: string) => { steps.push(n); }, event: (name: string, data: Record<string, unknown>) => { events.push({ name, data }); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(steps).toEqual(['layout:moved', 'layout:shipped', 'edge:escape']);
    expect(events[0]!.data.paths).toEqual(['~/sim-elanous-root/repo', '~/sim-elanous-root/work/fleet', '~/sim-elanous-root/repo', '~/sim-elanous-root/repo/.universe-cache', '~/sim-elanous-root/universes']);
  });
  test('sim-world kernel, both engines', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'host-layout-fleet-'));
    try {
      const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'HOST-LAYOUT-FLEET', stateRoot, runId: 'host-layout-fleet-1', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map((r) => [r.scenario, r.engine, r.verdict])).toEqual([['HOST-LAYOUT-FLEET', 'legacy', 'pass'], ['HOST-LAYOUT-FLEET', 'graph', 'pass']]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 60_000);
});
