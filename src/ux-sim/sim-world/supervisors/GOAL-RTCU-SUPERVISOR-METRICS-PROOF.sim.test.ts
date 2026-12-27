import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeRtcuSupervisorStats } from '../../../rtcu/supervisor-stats.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { proveSupervisorMetrics, simWorldScenarios } from './GOAL-RTCU-SUPERVISOR-METRICS-PROOF.js';

const EXPECTED_IDS = ['GOAL-RTCU-SUPERVISOR-METRICS-PROOF', 'RTCU-SUPERVISOR-METRICS-EMPTY', 'RTCU-SUPERVISOR-METRICS-CORRUPT-AND-WINDOW'] as const;

test('supervisor metrics pack scenes and pinned green expect rows exist', () => {
  const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  const table = JSON.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, 'expect/supervisors', `${EXPECTED_IDS[0]}.json`), 'utf8'));
  for (const id of EXPECTED_IDS) {
    expect(pack.scenarios.some(row => row.id === id)).toBe(true);
    expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  }
});

for (const scene of simWorldScenarios) {
  test(scene.title, async () => {
    const root = mkdtempSync(join(tmpdir(), 'rtcu-sup-metrics-'));
    try {
      const recorder = createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1 });
      expect(await scene.run({
        universeRoot: root, scenarioId: scene.id, seed: 1, world: 'supervisors', engine: 'legacy',
        random: () => 0.5, recorder, device: () => { throw new Error('No devices required'); },
        readProduct: () => { throw new Error('Unexpected product read'); },
      })).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

for (const mutation of [false, true]) {
  test(`live supervisor metrics proof, mutation=${mutation}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-sup-mut-'));
    try {
      const ctx = { universeRoot, scenarioId: EXPECTED_IDS[0], recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      const outcome = await proveSupervisorMetrics(ctx, mutation
        ? opts => ({ ...computeRtcuSupervisorStats(opts), falsePositives: 0, falsePositiveRate: 0 })
        : computeRtcuSupervisorStats);
      expect(outcome.ok).toBe(!mutation);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
