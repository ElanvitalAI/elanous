import { expect, test } from 'bun:test';
import { densityFixture, densityScene } from './subagent-density.js';
import { densityPolicy } from '../../../worker/subagent-density.js';

for (const kind of ['capacity', 'spike', 'stale', 'lost'] as const) {
  test(`real remote subagent entry: ${kind}`, async () => {
    expect((await densityScene(kind)).ok).toBe(true);
  });
}
test('measured zero running and usable output/GB·h; missing sample remains queued', async () => {
  const f = densityFixture();
  try {
    expect(f.kpi().hosts[0]).toMatchObject({ running: 0, usablePerGbHour: 2, spot: true });
    f.host({ guardian: { capacity: { subagentDensityManaged: true } } });
    await f.launch('missing');
    expect(f.port.densitySnapshot()).toEqual({ running: 0, queued: 1 });
    expect(f.kpi().hosts[0]).toMatchObject({ running: null, usablePerGbHour: null });
  } finally { await f.close(); }
});
test('sampled reservations are not counted twice; incoherent or malformed samples close admission', async () => {
  const f = densityFixture();
  try {
    f.sample.runningTaskIds = ['task-0'];
    for (let i = 0; i < 7; i++) await f.launch(`task-${i}`);
    // 출처: synthetic fixture has five free slots + one already reflected in headroom.
    expect(f.port.densitySnapshot()).toEqual({ running: 6, queued: 1 });
    f.sample.at++;
    await f.launch('incoherent');
    expect(f.port.densitySnapshot().queued).toBe(2);
    f.sample.at--;
    f.sample.tasks = [{ taskId: 'invalid', rssMb: NaN, cpuCores: 1 }];
    await f.launch('malformed');
    expect(f.port.densitySnapshot().queued).toBe(3);
  } finally { await f.close(); }
});
test('queue expiry releases tickets without spawning', async () => {
  const f = densityFixture();
  try {
    f.host({ memAvailGb: 0 }); await f.launch('timeout');
    f.advance(densityPolicy().maxQueueMs + 1);
    await f.port.hosts(); await f.flush();
    expect(f.port.densitySnapshot()).toEqual({ running: 0, queued: 0 });
    expect(f.finish).toHaveLength(0);
  } finally { await f.close(); }
});
test('CPU headroom also queues; abort clears the pending ticket', async () => {
  const f = densityFixture();
  f.host({ load1: 8 }); await f.launch('cpu-full');
  expect(f.port.densitySnapshot()).toEqual({ running: 0, queued: 1 });
  await f.close();
  expect(f.port.densitySnapshot()).toEqual({ running: 0, queued: 0 });
});
