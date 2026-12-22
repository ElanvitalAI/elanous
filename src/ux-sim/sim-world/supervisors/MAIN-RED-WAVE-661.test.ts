import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MAIN-RED-WAVE-661.js';

test('real Mac AX command scene rejects stale receipts and repeats in the same folder', async () => {
  const scenario = simWorldScenarios[0]!;
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === scenario.id)).toBe(true);
  const universeRoot = await mkdtemp(join(tmpdir(), 'mac-ax-receipts-'));
  try {
    for (const seed of [0.1, 0.8]) {
      const events: { kind: string; data: Record<string, unknown> }[] = [];
      const ctx: SimWorldScenarioContext = {
        world: 'supervisors', scenarioId: scenario.id, seed, engine: 'graph', universeRoot,
        random: () => seed,
        recorder: {
          ...createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scenario.id, engine: 'graph', seed }),
          event: (kind, data = {}) => { events.push({ kind, data }); },
        },
        device: () => { throw new Error('No devices requested'); },
      };
      expect(await scenario.run(ctx)).toEqual({ ok: true });
      const trace = JSON.parse(await readFile(join(universeRoot, 'mac-ax-phase1-trace.json'), 'utf8'));
      expect(trace.refusedIds).toEqual(Array.from({ length: 12 }, (_, i) => `bad-${i + 2}`));
      expect(new Set(trace.refusedIds).size).toBe(12);
      expect(trace.recoveredApplied).toBe(1);
      expect(trace.malformedReason).toBe('invalid_elements');
      expect(events.filter(row => row.kind === 'mac-ax.restarted').map(row => row.data.completed)).toEqual([
        ['bad-2', 'bad-3', 'bad-4', 'bad-5', 'bad-6', 'bad-7'],
      ]);
      expect(events.filter(row => row.kind === 'mac-ax.mutation-rejected').map(row => row.data.fault))
        .toEqual(['missing', 'wrong-id', 'duplicate', 'missing-command']);
    }
  } finally {
    await rm(universeRoot, { recursive: true, force: true });
  }
});
