// BATCH-MEMORY-STOP-AND-SHORT-ROOM: in a real goal batch, one body gives way when memory runs out, and long bodies leave places for short goals.
// Real: the goal batch, the worker fleet with its registry, the shipped policy numbers. Synthetic: the bodies, how much they hold, the clock, the host.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { folderUsage } from '../../../resource-ledger/body-usage.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const MINUTE = 60_000, TOTAL = 24_576; // 출처: #50862 a common worker host
const same = (got: unknown, want: unknown): SimWorldScenarioOutcome => JSON.stringify(got) === JSON.stringify(want) ? { ok: true }
  : simWorldFailure('the wrong body gave way, or a goal was lost', JSON.stringify({ got, want }));

interface Work { readonly min: number; readonly blind?: boolean; readonly files?: readonly string[]; readonly mb?: (ranMin: number, attempt: number) => number }

/** Goals in a real batch; every look moves the clock one minute, and a stopped body needs three to be gone. The host has its memory back half a minute later. `other` = memory somebody else on the host holds. */
async function batch(work: Readonly<Record<string, Work>>, opts: { places?: number; bodyMin?: number; other?: (at: number) => number; blind?: boolean; late?: boolean; proc?: { root: string; noMemoryFile: string } } = {}) {
  const store = new WorkerRegistryStore(':memory:');
  let at = 0;
  const live = new Map<string, { id: string; from: number; attempt: number; stopped: number | null }>(), attempts: Record<string, number> = {}, ended: Record<string, number> = {}, stops: string[] = [], starts: string[] = [];
  const mb = (ref: string) => { const b = live.get(ref)!; return work[b.id]!.mb?.(at - b.from, b.attempt) ?? 300; };
  // each of the running bodies looks once a minute
  const places = opts.places ?? 4, look = async () => { await new Promise<void>(done => setImmediate(done)); at += 1 / places; };
  const driver: FleetDriver = {
    id: opts.proc ? 'subagent' : 'child-harness',
    folder: ref => `/work/${ref}`,
    async spawn(input) {
      const id = input.goal!, attempt = attempts[id] = (attempts[id] ?? 0) + 1, ref = `${id}-${attempt}`;
      starts.push(ref); live.set(ref, { id, from: at, attempt, stopped: null });
      return { ref, registryId: `sim:${ref}`, adopt: false };
    },
    async collect(ref) {
      const b = live.get(ref)!;
      if (b.stopped !== null) return at - b.stopped >= 3 ? { result: { ok: false, summary: 'stopped' } } : {};
      return at - b.from >= work[b.id]!.min ? { result: { ok: true, summary: 'done' } } : {};
    },
    async stop(ref) {
      const b = live.get(ref)!, from = at;
      b.stopped = from; stops.push(ref);
      while (at - from < 3) await look();
      return 'stopped';
    },
    async rss(ref) { return opts.blind || work[live.get(ref)!.id]!.blind ? null : live.get(ref)!.stopped === null ? mb(ref) * 1024 ** 2 : 0; },
  };
  const free = () => TOTAL - (opts.other?.(at) ?? 0) - [...live].filter(([, b]) => (b.stopped === null || at - b.stopped < 3.5) && at - b.from < work[b.id]!.min).reduce((n, [ref]) => n + mb(ref), 0);
  const host = (freeRamMb: number) => ({ hostname: 'synthetic', cpus: 8, load1: 0, totalRamMb: TOTAL, freeRamMb });
  // A process table with one command per body, in its folder; `noMemoryFile` = that body's command runs, and its memory file is gone.
  const folderGib = (folder: string) => {
    const { root, noMemoryFile } = opts.proc!;
    rmSync(root, { recursive: true, force: true });
    [...live].filter(([, b]) => b.stopped === null).forEach(([ref, b], i) => {
      const dir = join(root, String(i + 1));
      mkdirSync(dir, { recursive: true }); symlinkSync(`/work/${ref}`, join(dir, 'cwd'));
      if (b.id !== noMemoryFile) writeFileSync(join(dir, 'smaps_rollup'), `Pss: ${mb(ref) * 1024} kB\n`);
    });
    return folderUsage(folder, root);
  };
  const policy = loadFleetBatchPolicy();
  try {
    const run = await runFleetBatch({
      goals: Object.entries(work).map(([id, w]) => ({ id, goal: id, ...(w.files ? { files: w.files } : {}) })), kind: driver.id, fleet: createWorkerFleet({ store, drivers: [driver], ...(opts.proc ? { folderGib } : {}) }), spotHost: () => false,
      policy: { ...policy, pollMs: MINUTE, goalTimeoutMin: opts.bodyMin ?? policy.goalTimeoutMin, dominantPhaseCutMin: undefined, room: { ...policy.room!, checkSec: 60 } }, llmSlots: places, host: host(opts.late ? 0 : TOTAL), remeasureHost: () => host(free()),
      now: () => at * MINUTE, sleep: look,
      onProgress: line => { const m = /^\[(done|failed|timeout|stopped)\] (\S+)/.exec(line); if (m) ended[m[2]!] = Math.round(at); },
    });
    return { states: Object.fromEntries(run.envelopes.map(e => [e.id, e.state])), why: Object.fromEntries(run.envelopes.map(e => [e.id, e.summary])), places: run.plan.slots.slots, stops, starts, attempts, ended };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF',
  title: 'Memory runs out: the largest body alone ends, its goal runs again, and the others finish',
  async run() {
    // the second goal grows without end the first time, and behaves when it runs again
    const r = await batch({ a: { min: 60, mb: () => 2000 }, big: { min: 30, mb: (ran, n) => n === 1 ? 1000 * ran : 900 }, b: { min: 60, mb: () => 3000 }, c: { min: 20 }, late: { min: 20 } });
    return same([r.stops, r.states, r.attempts], [['big-1'], { a: 'done', big: 'done', b: 'done', c: 'done', late: 'done' }, { a: 1, big: 2, b: 1, c: 1, late: 1 }]);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-TWICE',
  title: 'A goal that fills the memory again is ended for good and says why',
  async run() {
    const r = await batch({ a: { min: 80, mb: () => 2000 }, big: { min: 60, mb: ran => 1000 * ran } });
    return same([r.stops, r.states, /^memory: \d+ MB free, under 2048 MB; this body held \d+ MB, the most/.test(r.why.big!)], [['big-1', 'big-2'], { a: 'done', big: 'stopped' }, true]);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-OTHERS-MEMORY',
  title: 'Memory taken by something else ends no small body; when sizes are not known, the newest body goes',
  async run() {
    const other = (at: number) => at > 10 && at < 15 ? TOTAL : 0;
    const small = await batch({ a: { min: 30 }, b: { min: 30 } }, { other });
    const blind = await batch({ a: { min: 30 }, b: { min: 5 }, c: { min: 30 } }, { places: 2, blind: true, other: at => at > 10 && at < 11.5 ? TOTAL : 0 });
    return same([small.stops, small.states, blind.stops, blind.states], [[], { a: 'done', b: 'done' }, ['c-1'], { a: 'done', b: 'done', c: 'done' }]);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-LONG-BODIES',
  title: 'Four hours for a body: half of the places at most go on past 90 minutes, and the short goals run in the others',
  async run() {
    const long = Object.fromEntries(['l1', 'l2', 'l3', 'l4'].map(id => [id, { min: 1000 }]));
    const short = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`s${i + 1}`, { min: 20 }]));
    const r = await batch({ ...long, ...short }, { bodyMin: 240 });
    const longEnds = Object.keys(long).map(id => r.ended[id]!).sort((a, b) => a - b), shortEnds = Object.keys(short).map(id => r.ended[id]!);
    return same([r.places, longEnds.map(m => m <= 95 ? 90 : m >= 230 ? 240 : m), Object.keys(short).every(id => r.states[id] === 'done'), Math.max(...shortEnds) <= 165],
      [4, [90, 90, 240, 240], true, true]);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-FREE-PLACES',
  title: 'With a free place nobody has to give way: every long body gets its four hours',
  async run() {
    const r = await batch({ l1: { min: 200 }, l2: { min: 200 }, l3: { min: 200 } }, { bodyMin: 240 });
    return same([r.states, r.stops], [{ l1: 'done', l2: 'done', l3: 'done' }, []]);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-FREE-THEN-FULL',
  title: 'Three long bodies go on beside a free place; when it is taken again, one of them ends and half stay',
  async run() {
    const long = { l1: { min: 1000 }, l2: { min: 1000 }, l3: { min: 1000 } };
    // the fourth gives its memory back early and can only run again two hours in
    const r = await batch({ ...long, back: { min: 30, mb: () => 900 } }, { bodyMin: 240, other: at => at > 20 && at < 120 ? TOTAL : 0 });
    const ends = Object.keys(long).map(id => r.ended[id]!).sort((a, b) => a - b);
    return same([ends.map(m => m < 118 ? 'early' : m <= 130 ? 'gave way' : m >= 230 ? 'full time' : m), r.attempts.back, r.states.back], [['gave way', 'full time', 'full time'], 2, 'done']);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-LATE-START',
  title: 'A batch that found no place at first counts the places it got later',
  async run() {
    const r = await batch({ l1: { min: 200 }, l2: { min: 200 }, l3: { min: 200 } }, { bodyMin: 240, late: true });
    return same([r.places, r.states, r.stops], [0, { l1: 'done', l2: 'done', l3: 'done' }, []]);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-SAME-FILES',
  title: 'Two goals on one file: the first ended for memory still finishes before the second starts',
  async run() {
    const files = ['src/one.ts'];
    const r = await batch({ first: { min: 20, files, mb: (ran, n) => n === 1 ? 3000 * ran : 900 }, second: { min: 20, files } });
    return same([r.starts, r.states], [['first-1', 'first-2', 'second-1'], { first: 'done', second: 'done' }]);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-ONE-SIZE-UNKNOWN',
  title: 'One body of unknown size among known ones: nobody is the largest for sure, so the newest goes',
  async run() {
    const r = await batch({ a: { min: 30, mb: () => 2000 }, b: { min: 5 }, unknown: { min: 30, blind: true } }, { places: 2, other: at => at > 10 && at < 11.5 ? TOTAL : 0 });
    return same([r.stops, r.states], [['unknown-1'], { a: 'done', b: 'done', unknown: 'done' }]);
  },
}, {
  id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF-MEMORY-FILE-GONE',
  title: 'A command that still runs while its memory file cannot be read makes its body unknown, not small',
  async run(ctx) {
    const work = { a: { min: 30, mb: () => 2000 }, b: { min: 5 }, newest: { min: 30, mb: () => 900 } };
    const run = (noMemoryFile: string) => batch(work, { places: 2, other: at => at > 10 && at < 11.5 ? TOTAL : 0, proc: { root: join(ctx.universeRoot, 'proc'), noMemoryFile } });
    const unreadable = await run('newest'), readable = await run('none');
    // nobody is the largest for sure: the newest goes. With every size read, the largest goes.
    return same([unreadable.stops, unreadable.states, readable.stops, readable.states], [['newest-1'], { a: 'done', b: 'done', newest: 'done' }, ['a-1'], { a: 'done', b: 'done', newest: 'done' }]);
  },
}];
