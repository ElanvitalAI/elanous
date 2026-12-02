// SIM-WORLD supervisors · LAND-CAPACITY-AUTOSCALE (0.4.4 P0 · GUARDIAN · 대표 12-02 16:4x «랜딩이 병목이라고 한다면 꾸준하게 용량을
// 늘려야»). The product's land tick (tickLand) ⊕ desk port (landDesk over the real gate-desk ledger) ⊕ the product's merge-race retry
// (src/land-graph/merge-race.ts retryMergeRace) ⊕ the product's land signal (kit/stage-slots landSignalOf) over the TRAIN-DESK
// minute world. Only the outside is fake: the clock, the open PRs, the runners and GitHub's merge — a merge within `githubRecomputeSec`
// of the last one answers «Base branch was modified» (12-02 실측: 28 of 84 land-runs, a batch started in one second).
//   LAND-CAP-R1  32 ready · slots 16 · batches finish together → the old body re-runs every lost race (and loses the second) ·
//                the retry lands all 32 with one launch each (merges serialised under the HQ merge lock)
//   LAND-CAP-R2  guards: main moved on the PR's own file after its preflight → no merge-only retry (rc 7 → the tick's re-run →
//                landed once on the new main) · a JUD hold that arrives mid-land → held, never merged
//   LAND-CAP-T1  backlog 120 ready (3 hot-file lanes of 4) · slots 16 · host losses · races → ≥ 20 lands/h · every PR once ·
//                a hot lane never in flight twice · runners ≤ slots · the guardian's land signal sees the backlog (never «대기 0»)
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no gh · no mail.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { finish } from '../../../kit/gate-desk/index.js';
import { landSignalOf } from '../../../kit/stage-slots/index.js';
import { readHolds, setHold, vetoFor, type TickResult } from '../../../land-graph/land-graph.js';
import { retryMergeRace, type MergeRacePolicy } from '../../../land-graph/merge-race.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { TrainWorld, type LandBehaviour } from './train-desk.js';

const repo = resolve(import.meta.dir, '../../../..');
const trainPol = (parseYaml(readFileSync(join(repo, 'graphs/loop-agents/train-manager/agent.yaml'), 'utf8')) as { policies: Record<string, number> }).policies;
const POL: MergeRacePolicy = { retries: trainPol.land_merge_race_retries!, gapSec: trainPol.land_merge_race_gap_sec!, lockWaitSec: trainPol.land_merge_lock_wait_sec! };
const oneMinute = 60_000; // 출처: 내부 문서 `GATE-INTAKE` §10 (the TRAIN-DESK minute world's clock unit)
const githubRecomputeSec = 5; // 출처: #42057 — GitHub answers «Base branch was modified» for a merge a few seconds after the base moved (12-02 land-run receipts)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const same = (reason: string, got: unknown, want: unknown): SimWorldScenarioOutcome | null => (JSON.stringify(got) === JSON.stringify(want) ? null : fail(reason, { got, want }));
const sha = (n: number) => `${String(n).padStart(8, '0')}${'c'.repeat(32)}`;
const raceText = (main: string, head: string) => [
  `RATCHET_PREFLIGHT result=passed main=${main} head=${head} integ=${'e'.repeat(40)} exitCode=0 host=vm1`,
  '✓ isolation-gate(merge result 0000000000) PASS', 'STOP merge rc=1', '',
  'GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)', '[gh] pr merge FAILED rc=1'].join('\n');

/** The TRAIN-DESK world with GitHub's merge race: runners end at a second inside their minute and merge through one fake GitHub. */
class RaceWorld extends TrainWorld {
  /** the land command's merge-only retry on (this PR) · off (the body before it) */
  retry = true;
  mainLog: Array<{ at: number; sha: string; files: readonly string[] }> = [{ at: 0, sha: sha(0), files: [] }];
  lastMergeAt = -Infinity;
  lockFreeAt = 0;
  races = 0;
  /** the second inside its end minute a runner reaches the merge (pid → s) · a scene may pin it */
  endSec = new Map<number, number>();
  pin = new Map<number, number>();
  /** files of in-flight runners at each dispatch — a hot lane twice in flight is a violation */
  laneClash = 0;
  constructor(behave: (job: import('../../../kit/gate-desk/index.js').Job, n: number) => LandBehaviour, slots: number, readonly rnd: () => number) { super(behave, slots); }
  mainAt(t: number): string { let s = this.mainLog[0]!.sha; for (const m of this.mainLog) if (m.at <= t) s = m.sha; return s; }
  ghMerge(pr: number, t: number, files: readonly string[]): { ok: boolean; text: string } {
    if (this.merged.has(pr)) return { ok: false, text: 'Pull request is already merged' };
    if (t - this.lastMergeAt < githubRecomputeSec * 1000) { this.races++; return { ok: false, text: 'GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)' }; }
    this.lastMergeAt = t;
    this.mainLog.push({ at: t, sha: sha(this.mainLog.length), files });
    this.merged.add(pr); this.mergesOf.set(pr, (this.mergesOf.get(pr) ?? 0) + 1);
    return { ok: true, text: 'merged' };
  }
  /** an outside merge (another lander) on `files` at `t` */
  outsideMerge(t: number, files: readonly string[]): void { this.lastMergeAt = t; this.mainLog.push({ at: t, sha: sha(this.mainLog.length), files }); }
  async settleAsync(): Promise<void> {
    const due = [...this.fleet.values()].filter(x => !x.dead && !x.settled && this.now >= x.until && x.b.end !== 'hang');
    for (const x of due) if (!this.endSec.has(x.pid)) this.endSec.set(x.pid, this.pin.get(x.pr) ?? Math.floor(this.rnd() * 21));
    due.sort((a, b) => a.until + this.endSec.get(a.pid)! * 1000 - (b.until + this.endSec.get(b.pid)! * 1000) || a.pid - b.pid);
    for (const x of due) {
      x.settled = true; x.dead = true;
      if (x.b.end === 'host-lost') { finish(this.store, x.key, x.attempt, { rc: null, why: 'infra ssh-lost @vm2', failed: true }, this.now); continue; }
      let t = x.until + this.endSec.get(x.pid)! * 1000;
      const pr = this.prs.get(x.pr)!;
      const pre = this.mainAt(x.until - x.b.mins * oneMinute);
      const first = this.ghMerge(x.pr, t, pr.files);
      let out = first.ok ? { rc: 0, text: 'MERGED' } : { rc: 7, text: raceText(pre, x.head) };
      if (!first.ok && this.retry) {
        out = await retryMergeRace(out, pr, POL, {
          lock: () => { t = Math.max(t, this.lockFreeAt); return () => { this.lockFreeAt = t; }; },
          sleep: async (ms) => { t += ms; },
          mainNow: () => this.mainAt(t),
          changedFiles: (from, to) => { const i = this.mainLog.findIndex(m => m.sha === from); const j = this.mainLog.findIndex(m => m.sha === to); return i < 0 || j < 0 ? null : this.mainLog.slice(i + 1, j + 1).flatMap(m => m.files); },
          hold: () => vetoFor({ org: { path: join(this.dir, 'federation.yaml') } }, readHolds(this.stateRoot), pr),
          merged: () => this.merged.has(x.pr),
          merge: () => this.ghMerge(x.pr, t, pr.files),
        });
      }
      const path = join(this.stateRoot, 'gate-desk', 'receipts', x.key, 'receipt.json');
      mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, JSON.stringify(out));
      finish(this.store, x.key, x.attempt, { rc: out.rc, outTail: out.text.slice(-200), receiptPath: path }, this.now);
    }
  }
  checkLanes(): void {
    const seen = new Set<string>();
    for (const x of this.fleet.values()) {
      if (x.dead || x.settled) continue;
      for (const f of this.prs.get(x.pr)?.files ?? []) { if (seen.has(f)) this.laneClash++; seen.add(f); }
    }
  }
  async stepAsync(): Promise<void> { this.now += oneMinute; await this.settleAsync(); this.dispatch(); this.checkLanes(); }
}

const dur = (ctx: SimWorldScenarioContext, lo: number, hi: number) => lo + Math.floor(ctx.random() * (hi - lo + 1));
/** tick (every `every` min) ⊕ dispatch ⊕ the world's minute, for `mins` virtual minutes · the land signals the tick would send. */
async function drive(w: RaceWorld, mins: number, every = 2): Promise<{ signals: Array<Record<string, unknown>>; landedAt: number[] }> {
  const signals: Array<Record<string, unknown>> = []; const landedAt: number[] = [];
  for (let m = 0; m < mins; m++) {
    if (m % every === 0) {
      const before = new Set(w.landedRows().map(r => r.pr));
      const r: TickResult = await w.tick();
      signals.push(landSignalOf(r, [], w.slots, new Date(w.now), new Date(w.now)));
      for (const row of w.landedRows()) if (!before.has(row.pr)) landedAt.push(m);
      w.dispatch(); w.checkLanes();
    }
    await w.stepAsync();
  }
  return { signals, landedAt };
}

/** R1's stream through one body (retry on = this PR · off = before it) — exported for the printed table of the bun test. */
export async function raceRun(ctx: SimWorldScenarioContext, retry: boolean) {
  // one batch length per run (the same remote host and ratchet ⇒ the batch ends together, 12-02 06:10:35 → 06:22:xx)
  const mins = dur(ctx, 9, 11);
  const w = new RaceWorld(() => ({ mins, end: 'merge' }), 16, ctx.random); w.retry = retry;
  try {
    for (let i = 0; i < 32; i++) w.addPr(71001 + i);
    await drive(w, 120);
    const prs = [...w.prs.keys()];
    return { landed: prs.filter(n => w.landedRows(n).length === 1).length, launches: w.launches.length, twice: prs.filter(n => (w.mergesOf.get(n) ?? 0) > 1).length,
      stuck: w.ledger().filter(r => r.event === 'refused' && r.cls === 'merge-conflict').length, races: w.races, peak: w.peak };
  } finally { w.cleanup(); }
}

async function r1Race(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const old = await raceRun(ctx, false);
  const now = await raceRun(ctx, true);
  return same('R1 races: the retry lands all 32 with one launch each · the old body re-runs and loses lands', {
    nowLanded: now.landed, nowLaunches: now.launches, nowTwice: now.twice, nowStuck: now.stuck, nowPeak: now.peak <= 16,
    racesHappened: now.races > 0, oldWorse: old.launches > 32 || old.landed < 32, oldRefused: old.stuck > 0,
  }, { nowLanded: 32, nowLaunches: 32, nowTwice: 0, nowStuck: 0, nowPeak: true, racesHappened: true, oldWorse: true, oldRefused: true }) ?? { ok: true };
}

async function r2Guards(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new RaceWorld(() => ({ mins: 10, end: 'merge' }), 16, ctx.random);
  try {
    w.addPr(72001, { files: ['src/a.ts'] }); w.addPr(72002, { files: ['src/b.ts'] }); w.addPr(72003, { files: ['src/d.ts'] });
    // 72001 merges at second 3 · 72002 and 72003 reach GitHub 1 s later (lose the race)
    w.pin.set(72001, 3); w.pin.set(72002, 4); w.pin.set(72003, 4);
    await w.tick(); w.dispatch();
    for (let m = 0; m < 9; m++) await w.stepAsync();
    // minute 9: someone else lands on 72002's own file (after its preflight) · JUD holds 72003 mid-land
    w.outsideMerge(w.now + 30_000, ['src/b.ts']);
    setHold(w.stateRoot, 72003, 'security secret-leak (sim)', 'JUD', new Date(w.now));
    await drive(w, 60);
    const led = w.ledger();
    return same('R2 guards: own-file main move → no merge-only retry (re-run lands it) · a mid-land JUD hold → held, never merged', {
      landed: [72001, 72002, 72003].map(n => w.landedRows(n).length), launches: [72001, 72002, 72003].map(n => w.launches.filter(l => l.pr === n).length),
      ownFileRerun: led.some(r => r.pr === 72002 && r.event === 'decision' && r.why === 'base changed mid-merge · retry once'),
      held: led.filter(r => r.pr === 72003 && r.event === 'refused').map(r => r.cls)[0] ?? null, heldMerged: w.merged.has(72003),
    }, { landed: [1, 1, 0], launches: [1, 2, 1], ownFileRerun: true, held: 'held', heldMerged: false }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function t1Backlog(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const r = await backlogRun(ctx);
  return same('T1 backlog 120 → ≥ 20 lands/h · once each · hot lanes serial · runners ≤ slots · the signal sees the backlog', {
    allLanded: r.allLanded, twice: r.twice, firstHourAtLeast20: r.firstHour >= 20, laneClash: r.laneClash, peakWithinSlots: r.peak <= 16,
    signalSeesBacklog: r.signalSeesBacklog, signalAges: r.signalAges, demandRow: r.demand ? [r.demand.queue, r.demand.running, r.demand.executed, r.demand.failed] : null,
  }, { allLanded: true, twice: 0, firstHourAtLeast20: true, laneClash: 0, peakWithinSlots: true, signalSeesBacklog: true, signalAges: true, demandRow: [104, 16, 0, 0] }) ?? { ok: true };
}

/** T1's stream (backlog 120 · slots 16 · host losses · races) — exported for the printed table of the bun test. */
export async function backlogRun(ctx: SimWorldScenarioContext) {
  const w = new RaceWorld((job, n) => (n === 0 && ctx.random() < 0.04 ? { mins: dur(ctx, 2, 6), end: 'host-lost' } : { mins: dur(ctx, 8, 12), end: 'merge' }), 16, ctx.random);
  try {
    for (let i = 0; i < 108; i++) w.addPr(73001 + i);
    for (let g = 0; g < 3; g++) for (let k = 0; k < 4; k++) w.addPr(73201 + g * 10 + k, { files: [`src/hot${g}.ts`, `src/own${g}-${k}.ts`] });
    const first = await w.tick(); w.dispatch();
    const demand = (JSON.parse(readFileSync(join(w.stateRoot, 'land-graph', 'last-tick.json'), 'utf8')) as { demand?: Record<string, unknown> }).demand ?? null;
    const firstSignal = landSignalOf(first, [], w.slots, new Date(w.now), new Date(w.now));
    const { signals: rest, landedAt } = await drive(w, 180);
    const signals = [firstSignal, ...rest];
    const prs = [...w.prs.keys()];
    const firstHour = landedAt.filter(m => m < 60).length;
    const early = signals.slice(0, 5);
    return { allLanded: prs.every(n => w.landedRows(n).length === 1), twice: prs.filter(n => (w.mergesOf.get(n) ?? 0) > 1).length, firstHour,
      landed: prs.filter(n => w.landedRows(n).length === 1).length, lastLandMin: landedAt.length ? Math.max(...landedAt) : null, races: w.races, launches: w.launches.length,
      laneClash: w.laneClash, peak: w.peak, firstSignal: early[0] ? { waiting: early[0].waiting, ready: early[0].ready } : null, demand,
      signalSeesBacklog: early.some(s => (s.ready as number) > 0 && (s.waiting as number) > 0), signalAges: early.every(s => s.readyAgeMaxMin === null || typeof s.readyAgeMaxMin === 'number') };
  } finally { w.cleanup(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LAND-CAP-R1', title: 'land capacity: batches race at GitHub\'s merge → the merge-only retry lands all with one launch each · the old body re-runs and loses lands', run: r1Race },
  { id: 'LAND-CAP-R2', title: 'land capacity: main moved on the PR\'s own file → no merge-only retry (re-run lands it) · a mid-land JUD hold → held', run: r2Guards },
  { id: 'LAND-CAP-T1', title: 'land capacity: backlog 120 ready · slots 16 · host losses · races → ≥ 20 lands/h · hot lanes serial · the signal sees the backlog', run: t1Backlog },
];
