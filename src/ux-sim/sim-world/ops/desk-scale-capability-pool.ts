// DESK-SCALE-CAPABILITY-POOL (12-15 12:5x KST · OP): e4-evidence and sim-scene both need capability:userns — one pool (2 spots ×
// 2 slots). Each kind counted that whole pool as its own room and only the first kind asked («scale-up test-run +1 · e4-evidence»);
// sim-scene (120 queued · oldest 305 min) read «over · waiting answer» behind it every tick, so its demand never reached the guardian
// nor the spot fleet's desk ask. The scene drives the desk's real scale tick (liveScaleTick · only the room and the clock are
// simulated) and reads the request rows it writes.
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, liveDeskStore, liveScaleTick, loadJobKinds, readCapRows } from '../../../kit/gate-desk/live.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

const id = 'DESK-SCALE-CAPABILITY-POOL';
const TAG = 'capability:userns';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Kinds that need the same host tag share one capable pool — one ask sized for the whole pool, no sibling left «waiting answer»',
  async run(ctx) {
    const t0 = Date.UTC(2026, 11, 15, 3, 0);
    const kinds = loadJobKinds();
    const pool = [{ host: 'cap-a', free: 2, tags: [TAG] }, { host: 'cap-b', free: 2, tags: [TAG] }, { host: 'plain', free: 8, tags: [] as string[] }];
    const add = (root: string, kind: string, params: Record<string, string>): Job => submit(liveDeskStore(root), kinds, { kind, by: 'SIM', params }, t0).job;
    const e4 = (root: string, n: number) => { for (let i = 1; i <= n; i++) add(root, 'e4-evidence', { cell: `cell-${i}`, build: 'b'.repeat(40) }); };
    const sim = (root: string, n: number, from = 1) => { for (let pr = from; pr < from + n; pr++) add(root, 'sim-scene', { world: 'ops', scene: 'fixture', pr: String(pr), head: 'a'.repeat(40) }); };
    const run = (root: string, job: Job, host: string) => liveDeskStore(root).write({ ...job, host, status: 'running', startedAt: new Date(t0).toISOString() });
    const tick = (root: string, at: number) => liveScaleTick(root, { nowMs: at }, { room: (lane) => (lane === 'test-run' ? pool : []), laneCap: () => null });
    const asks = (root: string) => readCapRows(capacityLedgerPath(root)).flatMap((r) => (r.type === 'request' && r.kind === 'scale-up'
      ? [{ jobKind: r.jobKind, tag: r.requiredHostTag, slots: r.slots, queued: r.reason.queued, room: r.reason.room }] : []));
    const action = (report: ReturnType<typeof tick>, jobKind: string) => report.lanes.find((l) => l.lane === 'test-run' && l.jobKind === jobKind)?.action;
    const verify = (step: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desk.scale.pool', { step, actual });
      return isDeepStrictEqual(actual, expected) ? null : { ok: false as const, reason: step, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
    };

    ctx.recorder.step('C1: both kinds over on one free pool → one ask for the pool (Σ load − pool room once), every member rides it');
    const morning = join(ctx.universeRoot, 'morning');
    e4(morning, 15); sim(morning, 40); // e4 load 15×5/15 = 5 · sim 40×10/20 = 20 · pool room 4 → need 21 → +step_max 4
    tick(morning, t0);
    const after = tick(morning, t0 + 4 * 60_000); // past scale_up_after_min
    const c1 = verify('C1', [asks(morning), action(after, 'e4-evidence'), action(after, 'sim-scene')], [
      [{ jobKind: 'e4-evidence+sim-scene', tag: TAG, slots: 4, queued: 55, room: 4 }], 'scale-up +4', 'scale-up +4',
    ]);
    if (c1) return c1;

    ctx.recorder.step('E1: the busy pool is counted once — running of both kinds against its room, the ask names both waiting kinds');
    const busy = join(ctx.universeRoot, 'busy');
    const busyE4 = [add(busy, 'e4-evidence', { cell: 'run-1', build: 'b'.repeat(40) }), add(busy, 'e4-evidence', { cell: 'run-2', build: 'b'.repeat(40) })];
    const busySim = [add(busy, 'sim-scene', { world: 'ops', scene: 'fixture', pr: '901', head: 'a'.repeat(40) }), add(busy, 'sim-scene', { world: 'ops', scene: 'fixture', pr: '902', head: 'a'.repeat(40) })];
    busyE4.forEach((j) => run(busy, j, 'cap-a')); busySim.forEach((j) => run(busy, j, 'cap-b'));
    e4(busy, 9); sim(busy, 20); // pool load 3 + 10 = 13 · room 0 · running 4 → need 9 → blocked on capability → +4
    const blocked = tick(busy, t0);
    const e1 = verify('E1', [asks(busy), action(blocked, 'sim-scene')], [
      [{ jobKind: 'e4-evidence+sim-scene', tag: TAG, slots: 4, queued: 29, room: 0 }],
      `e4-evidence+sim-scene: blocked on capability ${TAG} · 29 queued`,
    ]);
    if (e1) return e1;

    ctx.recorder.step('E2: deploy — the new pool keeps its members\' earliest over-since (the ask is not delayed again)');
    const deploy = join(ctx.universeRoot, 'deploy');
    e4(deploy, 15); sim(deploy, 40);
    mkdirSync(join(deploy, 'gate-desk'), { recursive: true });
    writeFileSync(join(deploy, 'gate-desk', 'scale-state.json'), JSON.stringify({ lanes: { 'test-run:e4-evidence': { overSince: t0 - 30 * 60_000, emptySince: null }, 'test-run:sim-scene': { overSince: t0 - 60 * 60_000, emptySince: null } } }));
    const first = tick(deploy, t0);
    const e2 = verify('E2', [asks(deploy).map((a) => a.slots), action(first, 'sim-scene')], [[4], 'scale-up +4']);
    return e2 ?? { ok: true };
  },
}];
