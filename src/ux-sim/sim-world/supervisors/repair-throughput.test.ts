// REPAIR-THROUGHPUT sim scene under bun test — the pack row in sim-world-supervisors.yaml runs the same module through
// `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './repair-throughput.js';

test('REPAIR-THROUGHPUT · 150 queue on the shipped policy', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { world: 'supervisors', scenarioId: 'REPAIR-THROUGHPUT', seed: 1, engine: 'graph', universeRoot: '/nonexistent-repair-throughput',
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['REPAIR-THROUGHPUT']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect((events.find((e) => e.kind === 'repair-throughput')?.data as { perHour: number }).perHour).toBe(74);
}, 120_000);
