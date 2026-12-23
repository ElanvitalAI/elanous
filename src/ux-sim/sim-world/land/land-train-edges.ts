// LAND-TRAIN edge scenes (대표 12-04 06:49 «열차 그래프는 시뮬레이션 엣지 시나리오까지 충분히 검토»). The real graphs/land/train.yaml,
// its handlers, the queue intake (serveQueue) and the live classifiers (classifyCheck · landHeld · hasConflictMarkers) run; only the
// boundaries are fakes: the main tip, the train commit, the preflight scripts' exit code + output TEXT (as the scripts print it),
// the land command's exit code + output TEXT (as op-direct-land-v2.sh prints it), the queue file and PR resolution. Every scene runs
// seeds 1..3 (queue order and completion timing permuted by the seed); its expectation holds for every seed.
// (The speculative next-train scene belongs to the v2 pipelining PR.)
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reuseByIdentity } from '../../../cli/land-graph-cli.js';
import type { Receipt } from '../../../land-graph/land-graph.js';
import { loadNoSpinPolicy } from '../../../land-graph/no-spin/policy.js';
import { pregateCarryTouched } from '../../../land-graph/no-spin/verdict-carry.js';
import { runLandTrain, type TrainPorts, type LandReceipt, type ReviewResult } from '../../../land-graph/train/body.js';
import { classifyCheck, fetchPrHead, hasConflictMarkers, landHeld, livePorts } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { parseQueue, serveQueue, type QueueLine, type QueueStore } from '../../../land-graph/train/queue.js';
import { fileStackStore, parseStacks, releaseStacks } from '../../../land-graph/train/stacks.js';
import { liveRemoteIo, loadLandChecksPolicy } from '../../../land-graph/land-checks-remote.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const policy = (): LandTrainPolicy => parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
const sha = (n: number) => n.toString(16).padStart(40, '0');
const car = (pr: number, files: string[], extra: Partial<Car> = {}): Car =>
  ({ pr, head: sha(pr), files, changedLines: 40, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-sim`, ...extra });
const SEEDS = [1, 2, 3];
/** The idle wait of serveQueue in sims: a real (1 ms) timer, so in-flight trains' timers run while the loop waits. */
const tick = () => new Promise<void>((r) => setTimeout(r, 1));

/** Deterministic permutation by seed (mulberry32). */
function shuffle<T>(xs: readonly T[], seed: number): T[] {
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}

type Script = { rc: number; out: string };
const OK: Script = { rc: 0, out: 'RATCHET_PREFLIGHT result=passed' };
const TSC_OK: Script = { rc: 0, out: 'TSC_PREFLIGHT result=passed host=sim' };
const ISO_OK: Script = { rc: 0, out: 'ISOLATION result=passed' };
const LAND_OK = (pr: number): Script => ({ rc: 0, out: `OK batch-preflight receipt=/sim/r.json (ratchet·tsc·isolation = 합본 1회)\nmerged #${pr}` });

interface World {
  main: number; lands: number[]; checks: number[][]; receipts: LandReceipt[]; landing: number; maxLanding: number;
  /** another writer holds the land lock until this many land calls have waited */ lockHeldBy?: string;
}

/** Fake ports whose check and land answer with the scripts' text through the production classifiers. */
function ports(w: World, o: {
  check?: (cars: readonly Car[], n: number) => { ratchet: Script; tsc: Script; isolation: Script };
  land?: (car: Car, n: number) => Script;
  beforeLand?: () => void;
  conflict?: ReadonlySet<number>;
  seed?: number;
} = {}): TrainPorts {
  let landCalls = 0;
  return {
    async main() { return sha(0xa000 + w.main); },
    async build(_m, cars) {
      const merged = cars.filter((c) => !o.conflict?.has(c.pr));
      return { commit: merged.length ? sha(0xb000 + w.checks.length) : null, merged, conflicts: cars.filter((c) => o.conflict?.has(c.pr)).map((car) => ({ car, why: 'merge-tree conflict' })) };
    },
    async check(_c, _m, cars) {
      w.checks.push(cars.map((c) => c.pr));
      const r = o.check?.(cars, w.checks.length) ?? { ratchet: OK, tsc: TSC_OK, isolation: ISO_OK };
      return classifyCheck(r);
    },
    async land(c, receipt) {
      o.beforeLand?.();
      w.landing++; w.maxLanding = Math.max(w.maxLanding, w.landing);
      await new Promise((r) => setTimeout(r, ((o.seed ?? 1) * 7 + c.pr) % 5));
      w.landing--;
      const s = o.land?.(c, ++landCalls) ?? LAND_OK(c.pr);
      if (s.rc === 0) { w.lands.push(c.pr); w.receipts.push(receipt); w.main++; return { landed: true, detail: s.out, mergeSha: sha(0xa000 + w.main) }; }
      return { landed: false, held: landHeld(s.out, s.rc), detail: `rc=${s.rc} ${s.out}` };
    },
    now: () => w.checks.length * 300_000,
    ledger: () => {},
  };
}

const world = (): World => ({ main: 1, lands: [], checks: [], receipts: [], landing: 0, maxLanding: 0 });
const runOnce = (ctx: SimWorldScenarioContext, seed: number, queue: Car[], p: TrainPorts) =>
  runLandTrain(shuffle(queue, seed), p, policy(), { root: join(ctx.universeRoot, `graph-state-${seed}-${Math.random().toString(36).slice(2, 8)}`) });

/** A fake queue file + PR resolution (merged PRs resolve as skipped — the live resolver reads state MERGED). */
function fakeQueue(lines: QueueLine[]) {
  let q = [...lines];
  const store: QueueStore = {
    read: () => parseQueue(q.map((l) => `${l.pr}|${l.note}`).join('\n')),
    take: (prs) => { q = q.filter((l) => !prs.includes(l.pr)); },
    requeue: (ls) => { q = [...ls, ...q]; },
  };
  return { store, lines: () => q, append: (l: QueueLine) => { q.push(l); } };
}

type Result = { ok: true } | { ok: false; reason: string; diff: string };
async function everySeed(ctx: SimWorldScenarioContext, id: string, body: (seed: number) => Promise<string | null>): Promise<Result> {
  const fails: string[] = [];
  for (const seed of SEEDS) { const f = await body(seed); if (f) fails.push(`seed ${seed}: ${f}`); }
  ctx.recorder.event(id, { seeds: SEEDS, fails });
  return fails.length ? { ok: false, reason: `${id} failed`, diff: fails.join(' | ') } : { ok: true };
}

const sameSet = (a: readonly number[], b: readonly number[]) => [...a].sort().join(',') === [...b].sort().join(',');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-PREGATE-CARRY-CANDIDATES',
    title: 'A stale measured base cannot hide an eligible receipt for the same patch',
    run: async (ctx) => {
      const head = sha(0xa1), oldHead = sha(0xa2), patchId = sha(0xa3);
      const main = sha(0xb1), staleMain = sha(0xb2);
      const focused = ['src/change.test.ts'];
      const older: Receipt = { dir: '/sim/older-green', head: oldHead, host: 'sim', focused, rawDir: '/sim/raw', patchId, base: main };
      const newer = { ...older, dir: '/sim/newer-green', base: staleMain };
      const git = (args: readonly string[]) => {
        if (args[0] === 'rev-parse' || args[0] === 'merge-base') return { status: 0, stdout: main };
        if (args[0] === 'diff' && args.at(-1) === head) return { status: 0, stdout: 'src/change.ts' };
        if (args[0] === 'diff' && args.at(-2) === staleMain && args.at(-1) === main) {
          return { status: 0, stdout: focused.join('\n') };
        }
        return { status: 1, stdout: '' };
      };
      const maxFiles = loadNoSpinPolicy().carry.maxBaseDiffFiles;
      const carried: string[] = [];
      const select = (receipts: Receipt[]) => reuseByIdentity(receipts, head,
        () => ({ same: true, via: 'patch-id', patchId }),
        (event) => carried.push(event.from_head), 42858,
        (receipt) => pregateCarryTouched(git, receipt, head, 'origin/main', maxFiles) === null,
      );
      const chosen = select([older, newer]);
      const rejected = select([{ ...older, base: undefined }, newer]);
      const observed = { selected: chosen?.dir, reusedFrom: chosen?.reusedFrom, rejected: rejected === null, carried };
      ctx.recorder.event('pregate-carry-candidates', observed);
      return chosen?.dir === older.dir && chosen.head === head && chosen.reusedFrom === oldHead &&
        rejected === null && carried.length === 1 && carried[0] === oldHead
        ? { ok: true }
        : { ok: false, reason: 'Pregate carry did not honor candidate eligibility', diff: JSON.stringify(observed) };
    },
  },
  {
    id: 'LAND-TRAIN-EDGE-MAIN-MOVES',
    title: 'main moves between check and land (another lane lands): the cars still land on the receipt of the main they were checked on',
    run: (ctx) => everySeed(ctx, 'main-moves', async (seed) => {
      const w = world();
      const p = ports(w, { seed, beforeLand: () => { w.main += 1; } }); // another lane lands first
      const res = await runOnce(ctx, seed, [1, 2, 3].map((n) => car(n, [`src/mm${n}.ts`])), p);
      const checkedMain = sha(0xa000 + 1);
      return res.status === 'done' && sameSet(w.lands, [1, 2, 3]) && w.checks.length === 1 && w.receipts.every((r) => r.main === checkedMain) ? null
        : JSON.stringify({ lands: w.lands, checks: w.checks, mains: w.receipts.map((r) => r.main.slice(-4)) });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-LOCK-HELD',
    title: 'the land lock is held by another lane: two trains in flight still land one car at a time',
    run: (ctx) => everySeed(ctx, 'lock-held', async (seed) => {
      const w = world(); const q = fakeQueue(shuffle([11, 12, 13, 14, 15, 16], seed).map((pr) => ({ pr, note: '' })));
      const pol = policy();
      // One lock for every writer (the dispatcher holds it first): the fake land port serialises like flock does.
      let chain: Promise<unknown> = new Promise((r) => setTimeout(r, 3));
      const base = ports(w, { seed });
      const locked: TrainPorts = { ...base, land: (c, r) => { const next = chain.then(() => base.land(c, r)); chain = next.catch(() => {}); return next; } };
      let rounds = 0;
      const sum = await serveQueue({ queue: q.store, resolve: async (prs) => ({ cars: prs.map((n) => car(n, [n <= 13 ? `src/ux-sim/lk/${n}.ts` : `src/lk${n}.ts`])), skipped: [] }), // scene + normal = two trains
        runTrain: (cars) => runLandTrain(cars, locked, pol, { root: join(ctx.universeRoot, `lk-${seed}-${rounds++}`) }), ledger: () => {}, wait: tick, stop: () => q.lines().length === 0 }, pol);
      return sameSet(sum.landed, [11, 12, 13, 14, 15, 16]) && w.maxLanding === 1 ? null : JSON.stringify({ landed: sum.landed, maxLanding: w.maxLanding });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-HOST-DIES',
    title: 'the check host dies mid-run (ssh drop rc 255 · tsc no slot rc 2): no result on two hosts → every car lands and is named not measured, no culprit',
    run: (ctx) => everySeed(ctx, 'host-dies', async (seed) => {
      const w = world();
      const p = ports(w, { seed, check: () => ({ ratchet: { rc: 255, out: 'ssh: connect to host sim port 22: Connection reset by peer' }, tsc: { rc: 2, out: 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot' }, isolation: ISO_OK }) });
      const res = await runOnce(ctx, seed, [21, 22].map((n) => car(n, [`src/hd${n}.ts`])), p);
      return res.culprits.length === 0 && res.sentBack.length === 0 && sameSet(w.lands, [21, 22]) ? null
        : JSON.stringify({ culprits: res.culprits, sentBack: res.sentBack, lands: w.lands });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-SAME-FILE',
    title: 'two cars touching the same file never ride or fly together, even with several trains in flight',
    run: (ctx) => everySeed(ctx, 'same-file', async (seed) => {
      const w = world(); const pol = policy();
      const q = fakeQueue(shuffle([31, 32, 33, 34], seed).map((pr) => ({ pr, note: '' })));
      const files: Record<number, string[]> = { 31: ['src/shared.ts'], 32: ['src/shared.ts', 'src/b.ts'], 33: ['src/c.ts'], 34: ['src/d.ts'] };
      const flying = new Set<number>(); let together = false;
      const base = ports(w, { seed });
      let rounds = 0;
      const sum = await serveQueue({ queue: q.store, resolve: async (prs) => ({ cars: prs.map((n) => car(n, files[n]!)), skipped: [] }),
        runTrain: async (cars) => {
          for (const c of cars) flying.add(c.pr);
          if (flying.has(31) && flying.has(32)) together = true;
          try { return await runLandTrain(cars, base, pol, { root: join(ctx.universeRoot, `sf-${seed}-${rounds++}`) }); } finally { for (const c of cars) flying.delete(c.pr); }
        }, ledger: () => {}, wait: tick, stop: () => q.lines().length === 0 }, pol);
      return !together && sameSet(sum.landed, [31, 32, 33, 34]) ? null : JSON.stringify({ together, landed: sum.landed });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-HUB-ARRIVES',
    title: 'a hub car queued while a train is in flight rides alone in its own train',
    run: (ctx) => everySeed(ctx, 'hub-arrives', async (seed) => {
      const w = world(); const pol = policy();
      const q = fakeQueue([41, 42, 43].map((pr) => ({ pr, note: '' })));
      const files: Record<number, string[]> = { 41: ['src/h1.ts'], 42: ['src/h2.ts'], 43: ['src/h3.ts'], 49: ['src/graph-runner/runner.ts'], 44: ['src/h4.ts'] };
      const trains: number[][] = []; let rounds = 0; let appended = false;
      const base = ports(w, { seed });
      await serveQueue({ queue: q.store, resolve: async (prs) => ({ cars: prs.map((n) => car(n, files[n]!)), skipped: [] }),
        runTrain: async (cars) => {
          trains.push(cars.map((c) => c.pr));
          if (!appended) { appended = true; q.append({ pr: 49, note: 'hub' }); q.append({ pr: 44, note: '' }); }
          return runLandTrain(cars, base, pol, { root: join(ctx.universeRoot, `hub-${seed}-${rounds++}`) });
        }, ledger: () => {}, wait: tick, stop: () => q.lines().length === 0 }, pol);
      const hubTrain = trains.find((t) => t.includes(49));
      return hubTrain && hubTrain.length === 1 && sameSet(w.lands, [41, 42, 43, 44, 49]) ? null : JSON.stringify({ trains, lands: w.lands });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-HEAD-CHANGED',
    title: 'the author pushes after the check: the squash --match-head-commit merge fails → HOLD + requeue (never refused, never landed)',
    run: (ctx) => everySeed(ctx, 'head-changed', async (seed) => {
      const w = world();
      const p = ports(w, { seed, land: (c) => (c.pr === 52 ? { rc: 7, out: 'GraphQL: Head branch was modified. Review and try the merge again.\nSTOP merge rc=1' } : LAND_OK(c.pr)) });
      const res = await runOnce(ctx, seed, [51, 52, 53].map((n) => car(n, [`src/hc${n}.ts`])), p);
      return sameSet(w.lands, [51, 53]) && res.refused.length === 0 && res.sentBack.map((s) => s.pr).join(',') === '52' ? null
        : JSON.stringify({ lands: w.lands, refused: res.refused, sentBack: res.sentBack });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-CONFLICT-MARKERS',
    title: 'a head whose diff adds conflict markers never boards; marker-shaped text inside a line does not count',
    run: (ctx) => everySeed(ctx, 'conflict-markers', async () => {
      const bad = 'diff --git a/src/x.ts b/src/x.ts\n@@ -1 +1,5 @@\n+<<<<<<< HEAD\n+const a = 1;\n+=======\n+const a = 2;\n+>>>>>>> origin/main\n';
      const fine = 'diff --git a/src/y.ts b/src/y.ts\n@@ -1 +1 @@\n+const doc = "<<<<<<< marks a conflict";\n- <<<<<<< old removed line\n';
      return hasConflictMarkers(bad) && !hasConflictMarkers(fine) ? null : JSON.stringify({ bad: hasConflictMarkers(bad), fine: hasConflictMarkers(fine) });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-STALE-BASE',
    title: 'stale-base-revert on a car: handed to the smart-merge hook (back to the queue) when present, refused without it; the rest land',
    run: (ctx) => everySeed(ctx, 'stale-base', async (seed) => {
      const land = (c: Car) => (c.pr === 62 ? { rc: 10, out: 'REFUSE stale-base-revert: src/z.ts drops 14 lines of #42001\nSTOP stale-base-revert rc=1 (rebase/merge main first)' } : LAND_OK(c.pr));
      const w1 = world(); const repaired: number[] = [];
      const withHook: TrainPorts = { ...ports(w1, { seed, land }), repair: async (c, kind) => { repaired.push(c.pr); return { requested: true, note: `smart-merge ${kind}` }; } };
      const r1 = await runOnce(ctx, seed, [61, 62, 63].map((n) => car(n, [`src/sb${n}.ts`])), withHook);
      const w2 = world();
      const r2 = await runOnce(ctx, seed, [61, 62, 63].map((n) => car(n, [`src/sb${n}.ts`])), ports(w2, { seed, land }));
      const ok1 = sameSet(w1.lands, [61, 63]) && repaired.join(',') === '62' && r1.sentBack.map((s) => s.pr).join(',') === '62' && r1.refused.length === 0;
      const ok2 = sameSet(w2.lands, [61, 63]) && r2.refused.map((r) => r.pr).join(',') === '62';
      return ok1 && ok2 ? null : JSON.stringify({ hook: { lands: w1.lands, repaired, sentBack: r1.sentBack, refused: r1.refused }, plain: { lands: w2.lands, refused: r2.refused } });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-MAIN-RED-BEFORE',
    title: 'main is already red before a one-car train: one plain-main probe, the car goes back, nobody is blamed',
    run: (ctx) => everySeed(ctx, 'main-red-before', async (seed) => {
      const w = world();
      const redRatchet: Script = { rc: 1, out: 'RATCHET_TEST (fail) registry collision in graphs/registry.yaml\nRATCHET_PREFLIGHT result=failed' };
      const p = ports(w, { seed, check: () => ({ ratchet: redRatchet, tsc: TSC_OK, isolation: ISO_OK }) });
      const res = await runOnce(ctx, seed, [car(71, ['src/mrb.ts'])], p);
      return res.culprits.length === 0 && w.lands.length === 0 && w.checks.length === 2 && w.checks[1]!.length === 0 && res.sentBack.map((s) => s.pr).join(',') === '71' ? null
        : JSON.stringify({ checks: w.checks, culprits: res.culprits, sentBack: res.sentBack });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-FLAKY-TWICE',
    title: 'a timeout outside the car\'s files twice: re-checked once, then HOLD as a flaky suspect — never a culprit',
    run: (ctx) => everySeed(ctx, 'flaky-twice', async (seed) => {
      const w = world();
      const timeout: Script = { rc: 1, out: 'RATCHET_TEST (fail) candidate lockfile dependencies are installed [5043ms]\nRATCHET_TEST   ^ this test timed out after 5000ms.\nat src/self-implement/l8-merge-queue.test.ts:267\nRATCHET_PREFLIGHT result=failed' };
      const p = ports(w, { seed, check: (cars) => (cars.length ? { ratchet: timeout, tsc: TSC_OK, isolation: ISO_OK } : { ratchet: OK, tsc: TSC_OK, isolation: ISO_OK }) });
      const res = await runOnce(ctx, seed, [car(81, ['seat-state/RES/tools/pregate.py'])], p);
      return res.culprits.length === 0 && w.lands.length === 0 && res.sentBack.map((s) => s.pr).join(',') === '81' && w.checks.filter((c) => c.length).length === 2 ? null
        : JSON.stringify({ checks: w.checks, culprits: res.culprits, sentBack: res.sentBack });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-ALL-EJECTED',
    title: 'every car conflicts while the train is built: an empty train checks nothing and every car goes back',
    run: (ctx) => everySeed(ctx, 'all-ejected', async (seed) => {
      const w = world();
      const res = await runOnce(ctx, seed, [91, 92].map((n) => car(n, [`src/ae${n}.ts`])), ports(w, { seed, conflict: new Set([91, 92]) }));
      return res.status === 'done' && w.checks.length === 0 && sameSet(res.sentBack.map((s) => s.pr), [91, 92]) ? null
        : JSON.stringify({ status: res.status, checks: w.checks, sentBack: res.sentBack });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-RECEIPT-EXPIRED',
    title: 'the batch receipt is refused (expired · main not an ancestor): the per-PR preflight runs — unmeasured = HOLD, real red = refused',
    run: (ctx) => everySeed(ctx, 'receipt-expired', async (seed) => {
      const w = world();
      const land = (c: Car): Script => c.pr === 102 ? { rc: 6, out: 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot\nSTOP tsc-preflight rc=2 (land-enqueue 와 같은 main-delta 타입검사)' }
        : c.pr === 103 ? { rc: 6, out: 'RATCHET_PREFLIGHT result=failed\nSTOP preflight rc=1' } : { rc: 0, out: `merged #${c.pr}` };
      const res = await runOnce(ctx, seed, [101, 102, 103].map((n) => car(n, [`src/re${n}.ts`])), ports(w, { seed, land }));
      return w.lands.join(',') === '101' && res.sentBack.map((s) => s.pr).join(',') === '102' && res.refused.map((r) => r.pr).join(',') === '103' ? null
        : JSON.stringify({ lands: w.lands, sentBack: res.sentBack, refused: res.refused });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-GITHUB-DOWN',
    title: 'GitHub down (base lookup empty · governor hold · merge API): transport, never RED — cars HOLD and requeue',
    run: (ctx) => everySeed(ctx, 'github-down', async (seed) => {
      const w = world();
      const outs: Record<number, Script> = {
        111: { rc: 4, out: 'OK baseline-name-diff not applicable\nREFUSE base=' }, // 12-04 06:49 #42540
        112: { rc: 75, out: 'HOLD base-unknown (GitHub unavailable · quota/cooldown) — requeue' },
        113: { rc: 7, out: 'HTTP 502: Bad Gateway (https://api.github.com/graphql)\nSTOP merge rc=1' },
        // op-waiver.sh form of the empty base lookup
        114: { rc: 3, out: 'REFUSE PR base= (main 아님 · 착지 대상 아님) 3\nSTOP waiver rc=3' },
      };
      const res = await runOnce(ctx, seed, [111, 112, 113, 114].map((n) => car(n, [`src/gh${n}.ts`])), ports(w, { seed, land: (c) => outs[c.pr]! }));
      const notMain = landHeld('REFUSE base=release/0.4.4', 4) || landHeld('REFUSE PR base=release/x (main 아님)\nSTOP waiver rc=3', 3);
      return w.lands.length === 0 && res.refused.length === 0 && sameSet(res.sentBack.map((s) => s.pr), [111, 112, 113, 114]) && !notMain ? null
        : JSON.stringify({ refused: res.refused, sentBack: res.sentBack, wrongBaseHeld: notMain });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-QUEUE-LINES',
    title: 'the lane queue has duplicate, malformed and blank lines: each PR rides once, junk is never taken',
    run: (ctx) => everySeed(ctx, 'queue-lines', async (seed) => {
      const text = ['121|first', '', 'garbage line', '121|duplicate', '#x|bad', '122', '  123|spaced  ', '-5|negative', '0|zero'].join('\n');
      const parsed = parseQueue(text).map((q) => q.pr);
      const w = world(); const pol = policy();
      const q = fakeQueue(parseQueue(text));
      let rounds = 0;
      const sum = await serveQueue({ queue: q.store, resolve: async (prs) => ({ cars: prs.map((n) => car(n, [`src/ql${n}.ts`])), skipped: [] }),
        runTrain: (cars) => runLandTrain(shuffle(cars, seed), ports(w, { seed }), pol, { root: join(ctx.universeRoot, `ql-${seed}-${rounds++}`) }), ledger: () => {}, wait: tick, stop: () => q.lines().length === 0 }, pol);
      return parsed.join(',') === '121,122,123' && sameSet(sum.landed, [121, 122, 123]) && w.lands.length === 3 ? null : JSON.stringify({ parsed, landed: sum.landed, lands: w.lands });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-KILL-MID-LAND',
    title: 'the process dies after landing half a train: everything requeued, the next run skips merged PRs — no double land',
    run: (ctx) => everySeed(ctx, 'kill-mid-land', async (seed) => {
      const w = world(); const pol = policy();
      const merged = new Set<number>();
      const q = fakeQueue([131, 132, 133, 134].map((pr) => ({ pr, note: '' })));
      let killed = false; let rounds = 0;
      const base = ports(w, { seed });
      const dying: TrainPorts = { ...base, land: async (c, r) => {
        if (!killed && w.lands.length === 2) { killed = true; throw new Error('SIGKILL mid-landing'); }
        const out = await base.land(c, r); if (out.landed) merged.add(c.pr); return out;
      } };
      const sum = await serveQueue({ queue: q.store,
        resolve: async (prs) => ({ cars: prs.filter((n) => !merged.has(n)).map((n) => car(n, [`src/km${n}.ts`])), skipped: prs.filter((n) => merged.has(n)).map((pr) => ({ pr, why: 'state=MERGED' })) }),
        runTrain: (cars) => runLandTrain(shuffle(cars, seed), dying, pol, { root: join(ctx.universeRoot, `km-${seed}-${rounds++}`) }), ledger: () => {}, wait: tick, stop: () => q.lines().length === 0 }, pol);
      const dup = w.lands.length !== new Set(w.lands).size;
      return killed && !dup && sameSet(w.lands, [131, 132, 133, 134]) && sum.requeued.length > 0 ? null : JSON.stringify({ killed, lands: w.lands, requeued: sum.requeued });
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-REAL-GIT',
    title: 'real git: a car that conflicts leaves the train by merge-tree exit code (no markers in the train commit) and a pushed head is read fresh',
    run: (ctx) => everySeed(ctx, 'real-git', async (seed) => {
      // A real origin (bare) + clone in the scene universe: the live build port and the fresh-head fetch run unchanged.
      const root = join(ctx.universeRoot, `git-${seed}`); const origin = join(root, 'origin.git'); const repo = join(root, 'clone');
      mkdirSync(root, { recursive: true });
      // The live port's git inherits the process env: give it a committer identity for this scene (a CI box may have none).
      const ident = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
      const saved = Object.fromEntries(Object.keys(ident).map((k) => [k, process.env[k]]));
      Object.assign(process.env, ident);
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_COMMON_DIR;
      try {
      const g = (cwd: string, ...args: string[]) => { const x = spawnSync('git', args, { cwd, env, encoding: 'utf8' }); if (x.status !== 0) throw new Error(`git ${args.join(' ')}: ${x.stderr}`); return x.stdout.trim(); };
      g(root, 'init', '-q', '--bare', origin); g(root, 'clone', '-q', origin, repo);
      g(repo, 'checkout', '-q', '-b', 'main');
      writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n'); writeFileSync(join(repo, 'b.ts'), 'export const b = 1;\n');
      g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'base'); g(repo, 'push', '-q', 'origin', 'main');
      const main = g(repo, 'rev-parse', 'HEAD');
      const pr = (n: number, file: string, body: string) => {
        g(repo, 'checkout', '-q', '-B', `pr${n}`, main); writeFileSync(join(repo, file), body); g(repo, 'commit', '-qam', `pr ${n}`);
        g(repo, 'push', '-q', '-f', 'origin', `HEAD:refs/pull/${n}/head`); return g(repo, 'rev-parse', 'HEAD');
      };
      const h1 = pr(1, 'b.ts', 'export const b = 2;\n');
      const h2 = pr(2, 'a.ts', 'export const a = 2;\n');
      const h3 = pr(3, 'a.ts', 'export const a = 3;\n'); // conflicts with #2 inside the train
      g(repo, 'checkout', '-q', 'main');
      const state = join(root, 'state');
      const p = livePorts(policy(), { seatState: state, repo, tools: state, stateRoot: state, ledgerFile: join(state, 'train.jsonl'), landLock: join(state, 'land.lk'), predictorFile: join(state, 'predictor.json'), knowhowFile: join(state, 'KNOWHOW.md') }, () => {});
      const cars = shuffle([car(1, ['b.ts'], { head: h1 }), car(2, ['a.ts'], { head: h2 }), car(3, ['a.ts'], { head: h3 })], seed);
      const built = await p.build(main, cars);
      const tree = built.commit ? g(repo, 'show', `${built.commit}:a.ts`) : '';
      const firstA = cars.find((c) => c.pr !== 1)!.pr; const lostA = firstA === 2 ? 3 : 2;
      // the author pushes again: the fetched ref (not a cached head) is what boards
      const h3b = pr(3, 'a.ts', 'export const a = 33;\n'); g(repo, 'checkout', '-q', 'main');
      const fresh = fetchPrHead(repo, 3);
      const fails: string[] = [];
      if (built.conflicts.map((c) => c.car.pr).join(',') !== String(lostA)) fails.push(`conflicts ${JSON.stringify(built.conflicts.map((c) => [c.car.pr, c.why]))} ≠ [${lostA}]`);
      if (!sameSet(built.merged.map((c) => c.pr), [1, firstA])) fails.push(`merged ${JSON.stringify(built.merged.map((c) => c.pr))}`);
      if (/^(<{7}|>{7}|={7})/m.test(tree)) fails.push('conflict markers in the train commit');
      if (fresh !== h3b) fails.push(`fresh head ${fresh?.slice(0, 8)} ≠ pushed ${h3b.slice(0, 8)}`);
      return fails.length ? fails.join(' · ') : null;
      } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-STACK-RELEASE',
    title: 'stacked child: base lands → base flipped to main, needs-merge to repair, queued only on a GREEN receipt; open base / failed flip keep the pair; a line appended meanwhile survives',
    run: (ctx) => everySeed(ctx, 'stack-release', async (seed) => {
      // The real stack file under a real flock in the scene universe; only GitHub (landed · flip · receipt) is faked.
      const dir = join(ctx.universeRoot, `stacks-${seed}`); mkdirSync(dir, { recursive: true });
      const file = join(dir, 'lane.after'); const lock = join(dir, 'lane.queue.lk');
      const lines = shuffle(['10 11|chain head', '11 12|chain child', '20 21|base still open', '30 31|flip fails', 'junk line'], seed);
      writeFileSync(file, lines.join('\n') + '\n');
      const store = fileStackStore(file, lock);
      const q = fakeQueue([{ pr: 99, note: 'already queued' }]);
      const landed = new Set([10, 30]); const green = new Set<number>(); const flips: number[] = []; const repairs: number[] = [];
      const deps = {
        ...store, queue: q.store, ledger: () => {},
        baseLanded: (pr: number) => (pr === 20 && seed === 2 ? null : landed.has(pr)),
        retarget: (c: number) => { if (c === 31) return false; flips.push(c); return true; },
        needsMerge: (c: number) => { repairs.push(c); },
        green: (c: number) => green.has(c),
      };
      const fails: string[] = [];
      const t1 = releaseStacks(deps);
      // another writer (the lane) appends a pair while the child waits for its merge
      writeFileSync(file, readFileSync(file, 'utf8') + '40 41|appended meanwhile\n');
      const t2 = releaseStacks(deps); // nothing new: 11 still has no GREEN receipt
      green.add(11); landed.add(11);
      const t3 = releaseStacks(deps); // 11 released; its child 12 now flips (11 landed) and waits
      const left = parseStacks(readFileSync(file, 'utf8')).map((p) => `${p.base} ${p.child}${p.needsMerge ? '*' : ''}`).sort();
      if (t1.released.length || t1.waiting.join() !== '11') fails.push(`tick1 ${JSON.stringify(t1)}`);
      if (t2.released.length || !t2.waiting.includes(11)) fails.push(`tick2 ${JSON.stringify(t2)}`);
      if (t3.released.join() !== '11' || !t3.waiting.includes(12)) fails.push(`tick3 ${JSON.stringify(t3)}`);
      if (q.lines()[0]?.pr !== 11 || q.lines().filter((l) => l.pr === 11).length !== 1) fails.push(`queue ${JSON.stringify(q.lines().map((l) => l.pr))}`);
      if (flips.join() !== '11,12' || repairs.join() !== '11,12') fails.push(`flips ${flips} repairs ${repairs}`);
      if (left.join(' · ') !== ['11 12*', '20 21', '30 31', '40 41'].join(' · ')) fails.push(`left ${left.join(' · ')}`);
      return fails.length ? fails.join(' · ') : null;
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-MIRROR-LAGS',
    title: 'check host mirror lags main: the train commit bundle carries main itself (host has main + head after import) and mirror-fresh pulls main into the mirror',
    run: (ctx) => everySeed(ctx, 'mirror-lags', async (seed) => {
      // Real git: origin, a mirror frozen at an older main, a check host cloned from the mirror. The live createBundle runs unchanged.
      const root = join(ctx.universeRoot, `mirror-${seed}`); mkdirSync(root, { recursive: true });
      const env: NodeJS.ProcessEnv = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
      delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_COMMON_DIR;
      const g = (cwd: string, ...args: string[]) => { const x = spawnSync('git', args, { cwd, env, encoding: 'utf8' }); if (x.status !== 0) throw new Error(`git ${args.join(' ')}: ${x.stderr}`); return x.stdout.trim(); };
      const has = (cwd: string, sha: string) => spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd, env }).status === 0;
      const lane = join(root, 'lane'); const mirror = join(root, 'mirror.git'); const host = join(root, 'host');
      g(root, 'init', '-q', lane); g(lane, 'checkout', '-q', '-b', 'main');
      writeFileSync(join(lane, 'a.ts'), 'export const a = 0;\n'); g(lane, 'add', '.'); g(lane, 'commit', '-qm', 'old main');
      g(root, 'clone', '-q', '--bare', lane, mirror); g(root, 'clone', '-q', mirror, host); // the mirror stops here
      // main moves on (lands the mirror never saw) — 1..3 commits by seed
      for (let i = 1; i <= seed; i++) { writeFileSync(join(lane, 'a.ts'), `export const a = ${i};\n`); g(lane, 'commit', '-qam', `land ${i}`); }
      const main = g(lane, 'rev-parse', 'HEAD');
      g(lane, 'checkout', '-q', '-b', 'car', main); writeFileSync(join(lane, 'b.ts'), 'export const b = 1;\n'); g(lane, 'add', '.'); g(lane, 'commit', '-qm', 'car');
      const car = g(lane, 'rev-parse', 'HEAD'); g(lane, 'checkout', '-q', 'main');
      // the train commit: main ⊕ car with main as first parent (the shape `build` makes)
      const tree = g(lane, 'merge-tree', '--write-tree', main, car).split('\n')[0]!;
      const head = g(lane, 'commit-tree', tree, '-p', main, '-p', car, '-m', 'land-train');
      const io = liveRemoteIo(loadLandChecksPolicy());
      const bundle = io.createBundle(lane, '7', head, main);
      const fails: string[] = [];
      if (!bundle) return 'createBundle returned null for a train commit';
      g(host, 'fetch', '-q', 'origin', 'main'); // the host's own fetch: the mirror still lags
      if (has(host, main)) fails.push('scene setup: the lagging mirror already has main');
      const importBundle = () => spawnSync('git', ['fetch', '-q', bundle, '+refs/land-checks/*:refs/land-checks/*'], { cwd: host, env }).status === 0;
      // One land behind: the bundle alone is enough (it is cut below main, so it carries main itself).
      if (seed === 1 && !importBundle()) fails.push('one land behind: the bundle (cut at main^) did not import');
      // Further behind: the remote script's own mirror-fresh line pulls main into the local-path mirror first, then the host fetches.
      const line = readFileSync(join(process.cwd(), 'scripts/land/tsc-remote.sh'), 'utf8').split('\n').find((l) => l.startsWith('MIR='));
      if (!line) fails.push('tsc-remote.sh has no mirror-fresh line');
      else {
        spawnSync('bash', ['-c', line], { cwd: host, env });
        if (!has(mirror, main)) fails.push('mirror-fresh did not bring main into the mirror');
        g(host, 'fetch', '-q', 'origin', 'main');
        if (!importBundle()) fails.push('bundle did not import after mirror-fresh');
      }
      if (!has(host, main)) fails.push('main missing on the host');
      if (!has(host, head)) fails.push('train head missing on the host');
      io.removeLocal(bundle);
      return fails.length ? fails.join(' · ') : null;
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-CONFLICT-NO-HOTLOOP',
    title: 'a car that conflicts with main parks (built once, no requeue storm) until a new head with a GREEN receipt; a conflict only with another car still requeues',
    run: (ctx) => everySeed(ctx, 'conflict-no-hotloop', async (seed) => {
      const w = world(); const pol = policy();
      const q = fakeQueue(shuffle([141, 142, 143, 144], seed).map((pr) => ({ pr, note: '' })));
      let head141 = 'a'.repeat(40); let resolves141 = 0; const builds141: string[] = []; let builtWith143 = false;
      const base = ports(w, { seed });
      const p: TrainPorts = { ...base, async build(m, cars) {
        const conflicts: { car: Car; why: string; withMain?: boolean }[] = [];
        const ok: Car[] = [];
        for (const c of cars) {
          if (c.pr === 141) builds141.push(c.head);
          if (c.pr === 141 && c.head === 'a'.repeat(40)) { conflicts.push({ car: c, why: 'merge-tree conflict with main', withMain: true }); continue; }
          // 142 conflicts only with 143 riding before it in the same train
          if (c.pr === 142 && ok.some((x) => x.pr === 143)) { builtWith143 = true; conflicts.push({ car: c, why: 'merge-tree conflict with main ⊕ #143', withMain: false }); continue; }
          ok.push(c);
        }
        const r = await base.build(m, ok);
        return { ...r, conflicts: [...conflicts, ...r.conflicts] };
      } };
      const sum = await serveQueue({ queue: q.store,
        resolve: async (prs) => {
          const merged = new Set(w.lands);
          const cars = prs.filter((n) => !merged.has(n)).map((n) => {
            if (n !== 141) return car(n, [`src/nh${n}.ts`], { head: sha(0xc000 + n) });
            // the author merges main after the 4th look: a new head (with its receipt)
            if (++resolves141 === 4 + seed) head141 = 'b'.repeat(40);
            return car(141, ['src/nh141.ts'], { head: head141 });
          });
          return { cars, skipped: prs.filter((n) => merged.has(n)).map((pr) => ({ pr, why: 'state MERGED' })) };
        },
        runTrain: (cars) => runLandTrain(shuffle(cars, seed), p, pol, { root: join(ctx.universeRoot, `nh-${seed}-${w.checks.length}-${Math.random()}`) }),
        ledger: () => {}, wait: tick, stop: () => q.lines().length === 0 && w.lands.includes(141) }, pol);
      const fails: string[] = [];
      const staleBuilds = builds141.filter((h) => h === 'a'.repeat(40)).length;
      if (staleBuilds !== 1) fails.push(`#141 built ${staleBuilds}× on its conflicting head (want 1 — parked, no hot loop)`);
      if (!sum.parked.includes(141)) fails.push('#141 never parked');
      if (sum.parked.includes(142)) fails.push('#142 (conflict with another car only) was parked');
      if (!sameSet(w.lands, [141, 142, 143, 144])) fails.push(`lands ${JSON.stringify(w.lands)}`);
      if (new Set(w.lands).size !== w.lands.length) fails.push('double land');
      void builtWith143;
      return fails.length ? fails.join(' · ') : null;
    }),
  },
  {
    id: 'LAND-TRAIN-EDGE-HOLD-NO-HOTLOOP',
    title: 'a security car whose reviewer gives no verdict parks with a backoff (no requeue storm, no human card for transport) and lands once the reviewer answers; a card only after repeated transport holds',
    run: (ctx) => everySeed(ctx, 'hold-no-hotloop', async (seed) => {
      const w = world(); const pol = policy();
      const q = fakeQueue([{ pr: 151, note: '' }, { pr: 152, note: '' }]);
      let clock = 0; const reviews: number[] = [];
      // reviewer down for the first `down` calls (seed 3: long enough to reach the card), then PASS
      const down = seed === 3 ? pol.intake.cardAfterHolds + 1 : 2;
      const base = ports(w, { seed });
      const p: TrainPorts = { ...base,
        securityRequired: (c) => c.pr === 151,
        review: async (): Promise<ReviewResult> => { reviews.push(clock); return reviews.length <= down ? { verdict: 'none', securityFindings: [], findings: ['reviewer quota exhausted'] } : { verdict: 'PASS', securityFindings: [], findings: [] }; },
      };
      const sum = await serveQueue({ queue: q.store,
        resolve: async (prs) => ({ cars: prs.filter((n) => !w.lands.includes(n)).map((n) => car(n, [`src/hh${n}.ts`], { head: sha(0xd000 + n) })), skipped: prs.filter((n) => w.lands.includes(n)).map((pr) => ({ pr, why: 'state MERGED' })) }),
        runTrain: (cars) => runLandTrain(cars, p, pol, { root: join(ctx.universeRoot, `hh-${seed}-${reviews.length}-${w.checks.length}`) }),
        ledger: () => {}, now: () => clock,
        wait: async (ms) => { clock += ms; await tick(); },
        stop: () => q.lines().length === 0 && w.lands.includes(151) && w.lands.includes(152) }, pol);
      const fails: string[] = [];
      const backoff = pol.intake.holdBackoffSec * 1000;
      for (let i = 1; i < reviews.length; i++) if (reviews[i]! - reviews[i - 1]! < backoff) fails.push(`review ${i + 1} only ${(reviews[i]! - reviews[i - 1]!) / 1000}s after the last (backoff ${pol.intake.holdBackoffSec}s)`);
      if (reviews.length !== down + 1) fails.push(`${reviews.length} reviews (want ${down + 1}: one per backoff)`);
      if (!sameSet(w.lands, [151, 152])) fails.push(`lands ${JSON.stringify(w.lands)}`);
      const wantCards = down >= pol.intake.cardAfterHolds ? [151] : [];
      if (sum.cards.join() !== wantCards.join()) fails.push(`cards ${JSON.stringify(sum.cards)} ≠ ${JSON.stringify(wantCards)}`);
      return fails.length ? fails.join(' · ') : null;
    }),
  },
];
