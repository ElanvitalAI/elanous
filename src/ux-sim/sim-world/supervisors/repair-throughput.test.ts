// REPAIR-THROUGHPUT sim scene under bun test — the pack row in sim-world-supervisors.yaml runs the same module through
// `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { cronMinutes, simWorldScenarios } from './repair-throughput.js';

test('REPAIR-THROUGHPUT · 150 queue on the shipped policy', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { world: 'supervisors', scenarioId: 'REPAIR-THROUGHPUT', seed: 1, engine: 'graph', universeRoot: '/nonexistent-repair-throughput',
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['REPAIR-THROUGHPUT']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const metric = events.find((e) => e.kind === 'repair-throughput')?.data as { perHour: number; totalMin: number; repaired: number; spread: string };
  expect(metric.repaired).toBe(120);
  expect(metric.perHour).toBe(Math.round(metric.repaired / (metric.totalMin / 60)));
  expect(metric.spread).toBe('gate-a:25 gate-b:25 gate-c:25');
}, 120_000);

// Uniform hourly schedules only: reject irregular minutes and constraints in every other field.
test('throughput refuses cron expressions its interval model cannot represent', () => {
  for (const cron of ['0,1 * * * *', '*/7 * * * *', '*/90 * * * *', '0,60 * * * *', '7,7 * * * *', '7,37 9 * * *', '7,37 * 1 * *', '7,37 * * 1 *', '7,37 * * * 1', '7,37 * * * * extra']) expect(cronMinutes(cron)).toBeNull();
  expect(cronMinutes('7,37 * * * *')).toBe(30);
  expect(cronMinutes('*/10 * * * *')).toBe(10);
});
