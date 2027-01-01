// HOST-MEMORY-LEDGER-BODIES — fleet bodies and type checks of one server take their memory from one ledger.
// Real: the ledger file and its lock, the goal batch, the worker fleet with its registry, a process that is killed. Synthetic: the bodies, the clock, the host's memory.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { batchGoalFromRow, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { KNOB } from '../../../kit/resource-facts/cap-knobs.js';
import { fileSlotPorts, hostBodySeats, hostCheckGb, loadTscRadiusPolicy, withTscSlot } from '../../../kit/tsc-radius/live.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { bodySeatsEnv, takeBodySeats } from '../../../worker/body-seat.js';
import { launchElsewhere } from '../../../worker/launch-door.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { processTreeRss } from '../../../platform/process-tree-probe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MINUTE = 60_000; // of 28 GB 7 stay for the system and 14 for one type check: 7 for bodies, two child harnesses of 3
const sorted = (o: Record<string, unknown>) => Object.keys(o).sort().map(k => `${k}:${String(o[k])}`).join(' ');

function world(root: string, seats = true, TOTAL_GB = 28) {
  const policy = loadTscRadiusPolicy(), slots = { ...policy.slots, dir: join(root, 'slots') };
  const ports = { ...fileSlotPorts(slots, () => {}, true), memory: () => ({ totalGb: TOTAL_GB, availableGb: TOTAL_GB }) };
  const ledger = join(slots.dir, 'ledger.json'), rows = () => (JSON.parse(readFileSync(ledger, 'utf8')) as { kind: string; gb: number; group?: number }[]);
  const live = new Set<string>();
  let at = 0, most = 0, runs = 0;
  /** One batch of goals of `min` minutes. Several started together read the same free memory. */
  async function batch(goals: readonly (Omit<BatchGoal, 'goal'> & { id: string; min: number })[], inside?: () => void, more: { stuck?: number; force?: { pid: number; gone: Promise<unknown>; beforeKill?: () => void }; signal?: AbortSignal; env?: Record<string, string> } = {}) {
    const store = new WorkerRegistryStore(':memory:'), from = new Map<string, { at: number; min: number }>(), waits: string[] = [];
    const driver: FleetDriver = {
      id: 'child-harness',
      async spawn(input, _p, _e, _f, onPid) { if (more.stuck || more.force) onPid?.(more.stuck ?? more.force!.pid); const ref = `${input.goal}-${++runs}`; from.set(ref, { at, min: goals.find(g => g.id === input.goal)!.min }); live.add(ref); most = Math.max(most, live.size); inside?.(); return { ref, registryId: `sim:${ref}`, adopt: false }; },
      async collect(ref) { const b = from.get(ref)!; if (at - b.at < b.min) return {}; live.delete(ref); return { result: { ok: true, summary: 'done' } }; },
      async stop(ref) { if (more.stuck) throw new Error('its processes are still there'); if (more.force) { more.force.beforeKill?.(); process.kill(-more.force.pid, 'SIGKILL'); await more.force.gone; } live.delete(ref); return 'stopped'; },
    };
    const env = more.env ?? bodySeatsEnv('w', () => ({ guardian: { capacity: { [KNOB.memorySeats]: seats ? 1 : 0 } } }));
    const host = { hostname: 'synthetic', cpus: 32, load1: 0, totalRamMb: TOTAL_GB * 1024, freeRamMb: TOTAL_GB * 1024 };
    try {
      const run = await runFleetBatch({ kind: 'child-harness', goals: goals.map(({ min: _min, ...g }) => ({ ...g, goal: g.id })), fleet: createWorkerFleet({ store, drivers: [driver] }), spotHost: () => false,
        policy: { ...loadFleetBatchPolicy(), pollMs: MINUTE, dominantPhaseCutMin: undefined, room: undefined }, host, remeasureHost: () => host, hqHost: null, byHost: {}, bodySeats: takeBodySeats({ ...env }, { slots, ports, knobs: () => undefined }), signal: more.signal,
        now: () => at * MINUTE, sleep: async () => { await new Promise<void>(done => setImmediate(done)); at += 0.25; }, onProgress: line => { if (line.startsWith('[waiting]')) waits.push(line); } });
      return { states: Object.fromEntries(run.envelopes.map(e => [e.id!, e.state])), refusal: run.envelopes[0]!.refusal, waits };
    } finally { store.close(); }
  }
  const check = (gb = hostCheckGb(slots, ports.memory)!) => withTscSlot('affected', 'check inside a body', () => 'ran', () => {}, 'tsgo', 0, { policy: { ...policy, slots }, ports, reservationGb: gb });
  const kill = () => ports.write(ports.read().map(e => ({ ...e, pid: 2_147_483_646 })));
  const hold = (row: { kind: string; gb: number; pid?: number }) => ports.write([...ports.read(), { id: `held-${row.kind}`, pid: process.pid, owner: 'other', startedAt: Date.now(), ...row }]);
  return { dir: slots.dir, kill, batch, check, hold, rows, ledger, most: () => most, minutes: () => at };
}
const four = (w: ReturnType<typeof world>) => Promise.all([w.batch([{ id: 'a', min: 5 }, { id: 'b', min: 5 }]), w.batch([{ id: 'c', min: 5 }, { id: 'd', min: 5 }])]);
const all = (runs: readonly { states: Record<string, unknown> }[]) => sorted(Object.assign({}, ...runs.map(r => r.states)) as Record<string, unknown>);
const DONE = 'a:done b:done c:done d:done';

const CASES: Record<string, { title: string; run(root: string): Promise<unknown>; want: unknown }> = {
  '': { title: 'Two batches start together on one server: two bodies run, two wait, and all four finish', want: [2, DONE, true, 0, 4],
    run: async root => { const w = world(root), r = await four(w), off = world(join(root, 'off'), false); await four(off); return [w.most(), all(r), r.some(x => x.waits.some(l => l.includes('memory seat'))), w.rows().length, off.most()]; } },
  '-CHECK-INSIDE': { title: 'Bodies hold every seat they may have, and a type check of 14 GB inside one of them starts at once. On a 16 GB server one body runs at a time and its check still starts', want: [14, ['ran', 'ran'], 'a:done b:done', 9, ['ran', 'ran'], 1],
    run: async root => {
      const go = async (gb: number) => {
        const w = world(join(root, `${gb}`), true, gb), said: unknown[] = []; let size: number | null = 0;
        const r = await w.batch([{ id: 'a', min: 5 }, { id: 'b', min: 5 }], () => { said.push(w.check()); size = hostCheckGb({ ...loadTscRadiusPolicy().slots, dir: w.dir }, () => ({ totalGb: gb, availableGb: gb })); });
        return { said, size, states: sorted(r.states), most: w.most() };
      };
      const big = await go(28), small = await go(16);
      return [big.size, big.said, big.states, small.size, small.said, small.most];
    } },
  '-DEAD-OWNER': { title: 'The batch that held every seat was killed: the next body starts at its first try', want: [true, 'a:done', 0, 0],
    run: async root => {
      const w = world(root), other = spawn('sleep', ['120'], { stdio: 'ignore' }), gone = new Promise(done => other.once('exit', done));
      w.hold({ kind: 'body:child-harness', gb: 7, pid: other.pid! });
      const blocked = typeof w.check(15) === 'object';
      other.kill('SIGKILL'); await gone;
      const r = await w.batch([{ id: 'a', min: 5 }]);
      return [blocked, sorted(r.states), r.waits.length, w.rows().length];
    } },
  '-TIME-OVER': { title: 'No seat in twenty minutes: beside another body the goal goes to another server, and on a server without any body one starts', want: ['a:refused', true, true, 'a:done', true],
    run: async root => {
      const busy = world(join(root, 'busy')), none = world(join(root, 'none'));
      busy.hold({ kind: 'body:child-harness', gb: 7 }); none.hold({ kind: 'future-check', gb: 12 });
      const r = await busy.batch([{ id: 'a', min: 5 }]), n = await none.batch([{ id: 'a', min: 5 }]);
      return [sorted(r.states), launchElsewhere(r.refusal), busy.minutes() <= 22, sorted(n.states), none.minutes() >= 20];
    } },
  '-NO-LEDGER': { title: 'The ledger cannot be read: every body starts as before', want: [4, DONE, '{broken'],
    run: async root => { const w = world(root); writeFileSync(w.ledger, '{broken'); const r = await four(w); return [w.most(), all(r), readFileSync(w.ledger, 'utf8')]; } },
  '-LARGE-GOAL': { title: 'A goal known to need 6 GB keeps the others out while it runs; a goal larger than the server runs alone', want: [1, 'a:done b:done', 1, 'a:done b:done'],
    run: async root => {
      const six = world(join(root, 'six')), huge = world(join(root, 'huge'));
      const r = await six.batch([{ id: 'a', min: 5, expectedRamMb: 6144 }, { id: 'b', min: 5 }]), h = await huge.batch([{ id: 'a', min: 5, expectedRamMb: 200_000 }, { id: 'b', min: 5 }]);
      return [six.most(), sorted(r.states), huge.most(), sorted(h.states)];
    } },
  '-KNOB': { title: 'Only a server whose knob is on uses seats. A batch started there by hand uses them too, and one started inside a body does not', want: [false, true, true, false, false, null],
    run: async root => {
      const { dir } = world(root), slots = { ...loadTscRadiusPolicy().slots, dir }, knobs = (host: string) => ({ guardian: { capacity: host === 'on' ? { [KNOB.memorySeats]: 1 } : {} } });
      const has = (env: Record<string, string | undefined>) => takeBodySeats(env, { slots, knobs: () => undefined }) !== null;
      const before = has({}), sent = bodySeatsEnv('on', knobs), first = has(sent), byHand = has({});
      const inside = has({ ELANOUS_PARENT_WORKER_ID: 'capsule:a' }) || has(sent); // `sent` is now what a command of a body in this process inherits
      has(bodySeatsEnv('off', knobs));
      return [before, first, byHand, inside, has({}), hostBodySeats(dir)];
    } },
  '-STOP-REFUSED': { title: 'A body that would not stop keeps its seat after its batch gave up, and after that batch was killed; when its processes are gone the seat is free', want: ['a:stopped', 1, true, true, 'b:done', 0],
    run: async root => {
      const w = world(root), stop = new AbortController(), body = spawn('sleep', ['120'], { stdio: 'ignore', detached: true }), gone = new Promise(done => body.once('exit', done));
      try {
        const r = await w.batch([{ id: 'a', min: 90, expectedRamMb: 6144 }], () => { setTimeout(() => stop.abort('batch stopped'), 5); }, { stuck: body.pid!, signal: stop.signal });
        const kept = w.rows().length, full = () => typeof w.check(16) === 'object', whileAlive = full();
        w.kill(); // the batch's own process is gone too
        const orphan = full();
        process.kill(-body.pid!, 'SIGKILL'); await gone;
        const next = await w.batch([{ id: 'b', min: 5, expectedRamMb: 6144 }]);
        return [sorted(r.states), kept, whileAlive, orphan, sorted(next.states), w.rows().length];
      } finally { try { process.kill(-body.pid!, 'SIGKILL'); } catch { /* already gone */ } }
    } },
  '-FORCED-STOP': { title: 'A forced stop ends the actual process before its memory seat is returned to the next body', want: ['a:stopped', true, 'SIGKILL', 0, 'b:done', 0],
    run: async root => {
      const w = world(root), stop = new AbortController(), body = spawn('sleep', ['120'], { stdio: 'ignore', detached: true });
      const gone = new Promise<string | null>(done => body.once('exit', (_code, signal) => done(signal)));
      try {
        let heldByBody = false;
        const r = await w.batch([{ id: 'a', min: 90, expectedRamMb: 6144 }], () => stop.abort('stop requested'), { force: { pid: body.pid!, gone, beforeKill: () => { heldByBody = w.rows().some(row => row.group === body.pid); } }, signal: stop.signal });
        const signal = await gone, remaining = w.rows().length;
        const next = await w.batch([{ id: 'b', min: 5, expectedRamMb: 6144 }]);
        return [sorted(r.states), heldByBody, signal, remaining, sorted(next.states), w.rows().length];
      } finally { try { process.kill(-body.pid!, 'SIGKILL'); } catch { /* already gone */ } }
    } },
  '-NEXT-SERVER': { title: 'The first server has no seat in time: the goal goes on to the second at once; with no other server left it says so and is placed again later', want: ['a:done', 'one two', 0, 'a:refused', true],
    run: async () => {
      const go = async (hosts: string[]) => {
        const asked: string[] = []; let waited = 0;
        const remote: NonNullable<RunFleetBatchInput['remote']> = { leaseMs: 60_000, harvestAtHq: true, ready: async () => true, run: async (host, g) => { asked.push(host);
          return { state: 'finished', envelope: { id: g.id!, goal: g.goal, lane: 'l', left: [], state: host === 'one' ? 'refused' : 'done', summary: host, ...(host === 'one' ? { refusal: 'slot-timeout' as const } : {}) } as never }; } };
        const store = new WorkerRegistryStore(':memory:');
        try {
          const run = await runFleetBatch({ kind: 'child-harness', goals: [{ id: 'a', goal: 'a' }], fleet: createWorkerFleet({ store, drivers: [] }), spotHost: () => false, policy: loadFleetBatchPolicy(), hqHost: 'hq', hqIdentity: 'hq',
            host: { hostname: 'hq', cpus: 8, load1: 0, totalRamMb: 32_768, freeRamMb: 32_768 }, byHost: {}, remoteRoom: { slots: Object.fromEntries(hosts.map((h, i) => [h, 9 - i])), skipped: [] }, remote, sleep: async ms => { waited += ms; } });
          return { asked, waited, states: sorted({ a: run.envelopes[0]!.state }), again: launchElsewhere(run.envelopes[0]!.refusal) };
        } finally { store.close(); }
      };
      const two = await go(['one', 'two']), one = await go(['one']);
      return [two.states, two.asked.join(' '), two.waited, one.states, one.again];
    } },
  '-MEASURED': { title: 'What a run held without its type checks is measured apart, goes with the goal from HQ to the server, and is the seat it takes there', want: [5120, 5120, 5, 'a:done'],
    run: async root => {
      const mb = 1024, tree = processTreeRss(10, [`10 1 ${2 * 1024 * mb} bun run child`, `11 10 ${3 * 1024 * mb} bun test`, `12 10 ${1024 * mb} node /repo/node_modules/.bin/tsc -p x`, `13 12 ${4 * 1024 * mb} /repo/lib/tsgo -p x`, `14 1 ${9 * 1024 * mb} other`].join('\n'))!;
      const body = (tree.bytes - tree.checkBytes) / 1024 ** 2;
      const row = { id: 'a', done: 'Run the goal', expectedRamMb: body, files: [], kind: 'code' } as unknown as GoalRow;
      const [sent] = parseGoalsText(JSON.stringify([batchGoalFromRow(row, 'a', null)])) as BatchGoal[];
      const w = world(root); let seat = 0;
      const r = await w.batch([{ ...sent!, id: 'a', cellId: undefined, min: 5 }], () => { seat = w.rows()[0]!.gb; });
      return [body, tree.checkBytes / 1024 ** 2, seat, sorted(r.states)];
    } },
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string, root: string): Promise<string | null> {
  const got = JSON.stringify(await CASES[name]!.run(root)), want = JSON.stringify(CASES[name]!.want);
  return got === want ? null : JSON.stringify({ got, want });
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `HOST-MEMORY-LEDGER-BODIES${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('body-seat', { ok: !red }); return red ? simWorldFailure('the server memory ledger differs', red) : { ok: true }; } }));
