import { expect, test } from 'bun:test';
import { createWindowsDensityTrigger } from '../../../../apps/desktop/src/win-subagent-density-bench.js';
import type { SimWorldScenarioContext } from '../types.js';
import { densityFixture, simWorldScenarios } from './win-subagent-density-bench.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events.length).toBe(1);
});

test('unbound adapter and secure desktop fail closed without starting capsules', async () => {
  const event = { type: 'bench-windows-subagents' as const, concurrent: 2 };
  expect(await createWindowsDensityTrigger()(event)).toEqual({ status: 'blocked', reason: 'needs CAPSULE-WORKSPACE-WINDOWS' });
  const f = densityFixture(true);
  f.port.inspect = async () => ({ platform: 'win32', devDrive: true, ntfs: true, secureDesktop: true });
  expect(await createWindowsDensityTrigger(f.port)(event)).toEqual({ status: 'blocked', reason: 'needs-human' });
  expect(f.starts()).toBe(0);
});

test('lost worker and malformed memory samples never count requested concurrency', async () => {
  for (const invalid of [false, true]) {
    const f = densityFixture(false);
    f.port.sample = async () => ({ live: 0, freeBytes: invalid ? NaN : 80, totalBytes: 100 });
    const result = await createWindowsDensityTrigger(f.port)({ type: 'bench-windows-subagents', concurrent: 3 });
    expect(result.status).toBe(invalid ? 'blocked' : 'measured');
    expect(f.rows.every(r => r.peakConcurrent === 0 && r.stop === (invalid ? 'adapter-failed' : 'worker-lost'))).toBe(true);
    expect(f.live.size).toBe(0);
  }
});

test('failed acquisition drains leases; failed KPI writes reject; overlapping trigger is refused', async () => {
  const event = { type: 'bench-windows-subagents' as const, concurrent: 3 };
  const f = densityFixture(false);
  const acquire = f.port.acquire;
  f.port.acquire = async (...args) => { if (f.starts() === 1) throw Error('fixture'); return acquire(...args); };
  expect(await createWindowsDensityTrigger(f.port)(event)).toEqual({ status: 'blocked', reason: 'adapter-failed' });
  expect(f.live.size).toBe(0);
  expect(f.rows[0]?.stop).toBe('adapter-failed');
  const g = densityFixture(false);
  g.port.appendKpi = async () => { throw Error('fixture-write-failed'); };
  const trigger = createWindowsDensityTrigger(g.port);
  const pending = trigger(event);
  expect(await trigger(event)).toEqual({ status: 'blocked', reason: 'bench-busy' });
  await expect(pending).rejects.toThrow('fixture-write-failed');
  expect(g.live.size).toBe(0);
});

test('cleanup failure stops the bench; invalid limits never admit work', async () => {
  const f = densityFixture(false);
  f.port.stop = async () => { throw Error('fixture-stop-failed'); };
  const trigger = createWindowsDensityTrigger(f.port);
  for (const concurrent of [0, -1, NaN, Infinity, 1.5]) {
    expect(await trigger({ type: 'bench-windows-subagents', concurrent })).toEqual({ status: 'blocked', reason: 'invalid-limit' });
  }
  expect(f.starts()).toBe(0);
  expect(await trigger({ type: 'bench-windows-subagents', concurrent: 1 })).toEqual({ status: 'blocked', reason: 'adapter-failed' });
  expect(f.starts()).toBe(1);
  expect(f.rows).toHaveLength(1);
  expect(f.rows[0]?.stop).toBe('adapter-failed');
});
