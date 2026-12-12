import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { discoverShardPackScenarios } from '../shard-registry.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-win-firstrun-nodistro-elevate-proof.js';

test('WSL no distro uses user mode without UAC; missing WSL elevates once', async () => {
  const root = mkdtempSync(join(process.cwd(), '.win-firstrun-sim-'));
  try {
    const scenario = simWorldScenarios[0]!;
    const pack = readFileSync(resolve(import.meta.dir, '../../worlds/packs/supervisors/goal-win-firstrun-nodistro-elevate-proof.yaml'), 'utf8');
    expect(pack).toContain(scenario.id);
    const table = JSON.parse(readFileSync(resolve(import.meta.dir, '../../worlds/expect/supervisors/goal-win-firstrun-nodistro-elevate-proof.json'), 'utf8'));
    expect(table.entries[`supervisors/${scenario.id}`]?.expect).toBe('green');
    expect(discoverShardPackScenarios('supervisors', resolve(import.meta.dir, '../../worlds'), { repoRoot: resolve(import.meta.dir, '../../../..') }))
      .toContainEqual({ id: scenario.id, module: 'src/ux-sim/sim-world/supervisors/goal-win-firstrun-nodistro-elevate-proof.ts' });
    const recorder = createSimWorldRecorder({ dir: join(root, 'rec'), world: 'supervisors', scenario: scenario.id, seed: 1, engine: 'graph' });
    const events: unknown[] = [];
    const recordEvent = recorder.event.bind(recorder);
    recorder.event = (kind, data) => { events.push({ kind, data }); recordEvent(kind, data); };
    const ctx = {
      world: 'supervisors', scenarioId: scenario.id, seed: 1, engine: 'graph', universeRoot: root, recorder,
    } as unknown as SimWorldScenarioContext;
    const result = await scenario.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'windows.first_run', data: expect.objectContaining({
      noDistro: expect.objectContaining({ kind: 'wsl-no-distro', kitMode: 'user', elevations: [false] }),
      noWsl: expect.objectContaining({ kind: 'wsl-missing', kitMode: 'elevate', elevations: [true] }),
      listError: expect.objectContaining({ kind: 'down', modes: [], elevations: [] }),
      listErrorUnsigned: expect.objectContaining({ kind: 'down', modes: [], elevations: [] }),
    }) }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
