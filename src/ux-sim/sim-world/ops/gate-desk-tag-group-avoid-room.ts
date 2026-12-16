import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveScaleTick, loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

const run: SimWorldScenario['run'] = async (ctx) => {
  const t = Date.UTC(2026, 11, 16);
  const kinds = loadJobKinds();
  const boundary = { room: (lane: string) => lane === 'test-run' ? [
    { host: 'sim-a', free: 2, tags: ['capability:userns'] },
    { host: 'sim-b', free: 2, tags: ['capability:userns'] },
    { host: 'sim-c', free: 7, tags: [] },
  ] : [], laneCap: () => null };
  const observations = [];
  for (const [name, avoids, minutes] of [
    ['all', ['sim-a,sim-b', 'sim-a,sim-b', 'sim-a,sim-b'], 1],
    ['partial', ['sim-a', 'sim-a', 'sim-a'], 1],
    ['mixed', ['sim-a', 'sim-a', 'sim-b'], 1],
    ['none', ['', '', ''], 1],
    ['soft', ['sim-a,sim-b', 'sim-a,sim-b', 'sim-a,sim-b'], 16],
  ] as const) {
    const root = join(ctx.universeRoot, name);
    const store = liveDeskStore(root);
    for (let n = 0; n < 3; n++) submit(store, kinds, {
      kind: 'sim-scene', by: 'SIM', params: { world: 'synthetic', scene: `scene-${n}`, pr: String(n + 1), head: 'a'.repeat(40), avoid_hosts: avoids[n]! },
    }, t);
    const report = liveScaleTick(root, { nowMs: t + minutes * 60_000 }, boundary);
    const row = report.lanes.find((r) => r.lane === 'test-run' && r.jobKind === 'sim-scene' && r.queued === 3);
    const obs = { name, room: row?.room, avoidedRoom: row?.avoidedRoom ?? 0, over: row?.over, queued: row?.queued };
    observations.push(obs);
    if (name === 'all') {
      const later = liveScaleTick(root, { nowMs: t + 5 * 60_000 }, boundary);
      ctx.recorder.event('E1:scale-request', { requested: later.requested });
      if (!later.requested.some((r) => r.lane === 'test-run' && r.kind === 'scale-up' && r.slots > 0)) return { ok: false, diff: 'Missing tagged scale-up request' };
    }
  }
  ctx.recorder.event('E1:tag-group-room-demand', { observations });
  const expected = [
    { name: 'all', room: 0, avoidedRoom: 4, over: true, queued: 3 },
    { name: 'partial', room: 2, avoidedRoom: 2, over: false, queued: 3 },
    { name: 'mixed', room: 4, avoidedRoom: 0, over: false, queued: 3 },
    { name: 'none', room: 4, avoidedRoom: 0, over: false, queued: 3 },
    { name: 'soft', room: 4, avoidedRoom: 0, over: false, queued: 3 },
  ];
  return JSON.stringify(observations) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify({ observations, expected }) };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GATE-DESK-TAG-GROUP-AVOID-ROOM', title: 'Tagged desk room respects queued job avoids', run }];
export { run };
