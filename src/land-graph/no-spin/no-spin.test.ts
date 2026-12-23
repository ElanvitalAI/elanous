// LAND-NO-SPIN (0.4.6 P0) — literal scenes over the shipped policy and fake edges (no git · no GitHub · no hosts):
//   ① head change with the same PR-own diff → shard verdicts carried (tsc · isolation) · ② a base change touching the deps
//   invalidates · ③ the 190× stack-retarget loop → backoff after N · ONE card · unstack · ④ a merged child unstacks at once ·
//   ⑤ the unmeasured send-back loop parks with backoff and cards once · ⑥ baseline-failing focused with a main-red proof lands
//   with a debt row · ⑦ every refusal row carries `next` · ⑧ review-required names the review loop.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLoopBreaker, backoffSec } from './loop-breaker.js';
import { NO_SPIN_POLICY_FILE, parseNoSpinPolicy } from './policy.js';
import { baseTouches, createShardCarry, pregateCarryTouched, type CarryCar } from './verdict-carry.js';
import { releaseStacks, type StackDeps, type StackPair } from '../train/stacks.js';
import { serveQueue, type ServeDeps } from '../train/queue.js';
import { parseLandTrainPolicy, type Car } from '../train/plan.js';
import { runLandTrain, type TrainPorts, type TrainRunResult, type ShardResult } from '../train/body.js';
import { decide, withRefusalNext, REVIEW_LOOP_OWNER, type Facts, type PrInfo, type Receipt } from '../land-graph.js';
import { nextAction } from '../red-receipt.js';
import { replayServe } from './replay.js';

const policy = parseNoSpinPolicy(readFileSync(NO_SPIN_POLICY_FILE, 'utf8'));
const trainPolicy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
trainPolicy.check.unmeasuredLands = false; // these scenes are about the car that goes back (UNMEASURED-DOES-NOT-HOLD switched off)
const sha = (n: number) => n.toString(16).padStart(40, '0');
const N = policy.loop.repeatN;

describe('policy', () => {
  test('the shipped YAML parses and every knob is required', () => {
    // 출처: #42858 LAND-NO-SPIN scene bound (graphs/policies/land-no-spin.yaml)
    expect(policy.loop.repeatN).toBeGreaterThan(0);
    expect(policy.carry.verdicts).toEqual(['green']);
    expect(() => parseNoSpinPolicy(readFileSync(NO_SPIN_POLICY_FILE, 'utf8').replace(/\n {2}repeat_n: \d+\n/u, '\n'))).toThrow(/repeat_n/u);
  });
});

describe('loop breaker', () => {
  test('N strikes of one cause → backoff doubles · ONE card · a new cause starts over', () => {
    const b = createLoopBreaker(() => policy.loop);
    const s = Array.from({ length: N + 2 }, (_, i) => b.strike('car:1', 'unmeasured', 1_000 * i));
    expect(s.slice(0, N - 1).every((x) => !x.backoff)).toBe(true);
    expect(s[N - 1]!.backoff).toBe(true);
    expect(s.filter((x) => x.cardNow).length).toBe(1);
    expect(s[N - 1]!.cardNow).toBe(true);
    expect(backoffSec(N + 1, policy.loop)).toBe(Math.min(policy.loop.backoffBaseSec * 2, policy.loop.backoffMaxSec));
    expect(b.strike('car:1', 'other cause', 99_000).count).toBe(1);
  });
  test('the book survives a restart (file)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nospin-'));
    try {
      const f = join(dir, 'loops.json');
      const a = createLoopBreaker(() => policy.loop, { file: f });
      for (let i = 0; i < N; i++) a.strike('stack:1:2', 'retarget-failed', i);
      const b = createLoopBreaker(() => policy.loop, { file: f });
      expect(b.get('stack:1:2')?.count).toBe(N);
      expect(b.strike('stack:1:2', 'retarget-failed', N).cardNow).toBe(false); // carded before the restart
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('shard verdict carry', () => {
  const OLD = sha(0xa1), NEW = sha(0xa2), M1 = sha(0x1), M2 = sha(0x2);
  const cars = (head: string): CarryCar[] => [{ pr: 7, head, files: ['src/x/a.ts'] }];
  const make = (changed: string[] | null) => createShardCarry({ policy: () => policy.carry, sameIdentity: (_pr, a, b) => (a === OLD && b === NEW) || a === b, baseChanged: () => changed });
  test('① head change with the same PR-own diff on the same main → carried', () => {
    const c = make([]);
    c.record('tsc', M1, sha(0xc1), cars(OLD), { verdict: 'green', detail: 'tsc ok' }, 0);
    expect(c.lookup('tsc', M1, cars(NEW), 1)?.via).toBe('same-main');
  });
  test('② a base change outside the deps keeps it · one touching own files or a dep glob invalidates', () => {
    const keep = make(['docs/x.md']); keep.record('tsc', M1, sha(0xc1), cars(OLD), { verdict: 'green', detail: '' }, 0);
    expect(keep.lookup('tsc', M2, cars(NEW), 1)?.via).toBe('base-untouched');
    const own = make(['src/x/a.ts']); own.record('tsc', M1, sha(0xc1), cars(OLD), { verdict: 'green', detail: '' }, 0);
    expect(own.lookup('tsc', M2, cars(NEW), 1)).toBeNull();
    const glob = make(['tsconfig.json']); glob.record('tsc', M1, sha(0xc1), cars(OLD), { verdict: 'green', detail: '' }, 0);
    expect(glob.lookup('tsc', M2, cars(NEW), 1)).toBeNull();
    // tsc is conservative: any TS change on main (an import chain is not tracked) invalidates
    const anyTs = make(['src/other/far.ts']); anyTs.record('tsc', M1, sha(0xc1), cars(OLD), { verdict: 'green', detail: '' }, 0);
    expect(anyTs.lookup('tsc', M2, cars(NEW), 1)).toBeNull();
    const unread = make(null); unread.record('tsc', M1, sha(0xc1), cars(OLD), { verdict: 'green', detail: '' }, 0);
    expect(unread.lookup('tsc', M2, cars(NEW), 1)).toBeNull();
  });
  test('an own file main absorbed since the verdict still counts (measured own ∪ current own)', () => {
    const c = make(['src/x/gone.ts']);
    c.record('ratchet', M1, sha(0xc1), [{ pr: 7, head: OLD, files: ['src/x/a.ts', 'src/x/gone.ts'] }], { verdict: 'green', detail: '' }, 0);
    expect(c.lookup('ratchet', M2, cars(NEW), 1)).toBeNull();
  });
  test('a different own diff · unmeasured · red never carry', () => {
    const c = make([]);
    c.record('ratchet', M1, sha(0xc1), cars(OLD), { verdict: 'unmeasured', detail: '' }, 0);
    c.record('isolation', M1, sha(0xc1), cars(OLD), { verdict: 'red', detail: '' }, 0);
    expect(c.lookup('ratchet', M1, cars(OLD), 1)).toBeNull();
    expect(c.lookup('isolation', M1, cars(OLD), 1)).toBeNull();
    c.record('tsc', M1, sha(0xc1), cars(OLD), { verdict: 'green', detail: '' }, 0);
    expect(c.lookup('tsc', M1, cars(sha(0xdd)), 1)).toBeNull();
  });
  test('baseTouches caps the diff size', () => {
    expect(baseTouches(Array.from({ length: 5 }, (_, i) => `d/${i}.md`), [], { own: true, globs: [] }, 3).touched).toBe(true);
  });
  test('pregate carry: main since the receipt base touched a focused test → dropped · untouched → kept', () => {
    const git = (changed: string[]) => (args: readonly string[]) => args[0] === 'merge-base' || args[0] === 'rev-parse' ? { status: 0, stdout: `${M2}\n` }
      : args.includes(M2) && args.at(-1) === NEW ? { status: 0, stdout: 'src/x/a.ts\0' } : { status: 0, stdout: changed.map((f) => `${f}\0`).join('') };
    expect(pregateCarryTouched(git(['src/x/a.test.ts']), { base: M1, focused: ['src/x/a.test.ts'] }, NEW, 'origin/main', 400)).toMatch(/a\.test\.ts/u);
    expect(pregateCarryTouched(git(['docs/y.md']), { base: M1, focused: ['src/x/a.test.ts'] }, NEW, 'origin/main', 400)).toBeNull();
    expect(pregateCarryTouched(git([]), { focused: [] }, NEW, 'origin/main', 400)).toMatch(/no measured base/u);
  });
  test('TRAIN-SINGLE-CAR-1210: a repaired head 300+ behind (1500-file main diff, own / focused untouched) keeps its pregate carry under the shipped cap', () => {
    const max = parseNoSpinPolicy(readFileSync(NO_SPIN_POLICY_FILE, 'utf8')).carry.maxBaseDiffFiles;
    const big = Array.from({ length: 1500 }, (_, i) => `src/other/f${i}.ts`);
    const git = (changed: string[]) => (args: readonly string[]) => args[0] === 'merge-base' || args[0] === 'rev-parse' ? { status: 0, stdout: `${M2}\n` }
      : args.includes('ls-tree') ? { status: 0, stdout: [...big, 'src/x/a.ts', 'src/x/a.test.ts'].map(f => `100644 blob ${M1} 9\t${f}\0`).join('') }
      : args.includes('cat-file') ? { status: 0, stdout: `${M1} blob 9\nexport {}\n` }
      : args.includes(M2) && args.at(-1) === NEW ? { status: 0, stdout: 'src/x/a.ts\0' } : { status: 0, stdout: changed.map((f) => `${f}\0`).join('') };
    expect(pregateCarryTouched(git(big), { base: M1, focused: ['src/x/a.test.ts'] }, NEW, 'origin/main', max)).toBeNull();
    // the real rule still drops it when main touched an own or focused file
    expect(pregateCarryTouched(git([...big, 'src/x/a.ts']), { base: M1, focused: ['src/x/a.test.ts'] }, NEW, 'origin/main', max)).toMatch(/own file src\/x\/a\.ts/u);
    // a tsc verdict still re-runs on a big TS main diff (glob rule, not the cap)
    expect(baseTouches(big, [], { own: true, globs: ['**/*.ts'] }, max).touched).toBe(true);
  });
});

describe('train check · shards carried and rehosted', () => {
  test('① an unmeasured ratchet re-runs on the next host · the next train of the same PR-own diff reuses tsc / isolation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nospin-train-'));
    try {
      const OLD = sha(0xa1), NEW = sha(0xa2), MAIN = sha(0x1);
      const runs: string[] = []; const events: Record<string, unknown>[] = [];
      const carry = createShardCarry({ policy: () => policy.carry, sameIdentity: (_p, a, b) => a === b || (a === OLD && b === NEW), baseChanged: () => [] });
      let ratchet: 'unmeasured' | 'green' = 'unmeasured';
      const ports: TrainPorts = {
        main: async () => MAIN,
        build: async (_m, cars) => ({ commit: sha(0xb0 + runs.length), merged: [...cars], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: '' }),
        land: async () => ({ landed: true, detail: 'ok', mergeSha: sha(0xe1) }),
        now: () => 0,
        ledger: (e) => { events.push(e); },
        shards: {
          pool: async () => [{ host: 'h1', spot: false }, { host: 'h2', spot: false }],
          run: async (kind, host): Promise<ShardResult> => { runs.push(`${kind}@${host.host}`); return { verdict: kind === 'ratchet' ? ratchet : 'green', detail: `${kind} ${host.host}` }; },
        },
        shardCarry: carry,
      };
      const car = (head: string): Car => ({ pr: 7, head, files: ['src/x/a.ts'], changedLines: 3, priorRefusals: 0, receipt: 'r' });
      const r1 = await runLandTrain([car(OLD)], ports, trainPolicy, { root: join(root, 'g1') });
      expect(r1.landed).toEqual([]);
      expect(runs.filter((r) => r.startsWith('ratchet')).length).toBe(2 * (1 + (trainPolicy.check.unmeasuredKeepBundle ?? 0))); // Both hosts are tried on each new commit.
      expect(events.some((e) => e.event === 'train.shard-rehost')).toBe(true);
      const before = runs.length; const evBefore = events.length; ratchet = 'green';
      const r2 = await runLandTrain([car(NEW)], ports, trainPolicy, { root: join(root, 'g2') });
      expect(r2.landed.map((l) => l.pr)).toEqual([7]);
      const second = runs.slice(before);
      expect(second.every((r) => r.startsWith('ratchet'))).toBe(true); // tsc · isolation carried, not run again
      expect(events.slice(evBefore).filter((e) => e.event === 'train.shard-carried').map((e) => e.shard).sort()).toEqual(trainPolicy.check.shards.filter((k) => k !== 'ratchet').sort());
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('stack release · the 190× loop', () => {
  const pairOf = (): StackPair => ({ base: 42560, child: 42555, note: '', needsMerge: false });
  function deps(child: { state: string; base: string } | null, retargetOk = false) {
    let pairs = [pairOf()]; const events: Record<string, unknown>[] = []; const cards: string[] = []; let t = 0; let retargets = 0;
    const breaker = createLoopBreaker(() => policy.loop);
    const d: StackDeps = {
      read: () => pairs, write: (_b, after) => { pairs = [...after]; },
      baseLanded: () => true, retarget: () => { retargets++; return retargetOk; }, needsMerge: () => {}, green: () => false,
      queue: { read: () => [], take: () => {}, requeue: () => {} }, ledger: (e) => { events.push(e); },
      childState: () => child, stackPolicy: () => policy.stack, breaker, card: (_to, body) => { cards.push(body); }, loopOwner: () => policy.loop.cardOwner,
      now: () => t,
    };
    return { d, events, cards, pairs: () => pairs, tick: (ms: number) => { t += ms; }, retargets: () => retargets };
  }
  test('③ retarget failing every 30 s → backoff after N · ONE card · unstack — no spin', () => {
    const w = deps({ state: 'OPEN', base: 'claude-op/base' });
    for (let i = 0; i < 190; i++) { releaseStacks(w.d); w.tick(30_000); }
    expect(w.retargets()).toBeLessThanOrEqual(policy.stack.unstackAfterFailures);
    expect(w.events.filter((e) => e.event === 'train.stack-retarget-failed').length).toBe(w.retargets());
    expect(w.events.filter((e) => e.event === 'train.stack-unstack').length).toBe(1);
    expect(w.cards.length).toBe(1);
    expect(w.pairs()).toEqual([]);
  });
  test('④ the child is already merged (12-05 #42555) → dropped on the first pass, no gh call', () => {
    const w = deps({ state: 'MERGED', base: 'main' });
    releaseStacks(w.d);
    expect(w.retargets()).toBe(0);
    expect(w.events.map((e) => e.event)).toEqual(['train.stack-unstack']);
    expect(w.cards.length).toBe(0);
    expect(w.pairs()).toEqual([]);
  });
  test('a child already on main counts as retargeted', () => {
    const w = deps({ state: 'OPEN', base: 'main' });
    releaseStacks(w.d);
    expect(w.retargets()).toBe(0);
    expect(w.events.some((e) => e.event === 'train.stack-retarget' && e.already === true)).toBe(true);
  });
});

describe('serve queue · the unmeasured send-back loop', () => {
  test('⑤ a car sent back unmeasured N times parks with backoff and cards once (other cars are not blocked)', async () => {
    let lines = [{ pr: 7, note: '' }]; let t = 0; let ticks = 0;
    const events: Record<string, unknown>[] = []; const cards: string[] = []; const runs: number[] = [];
    const breaker = createLoopBreaker(() => policy.loop);
    const res = (over: Partial<TrainRunResult>): TrainRunResult => ({ status: 'done', path: [], runId: undefined, landed: [], refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [], ...over }) as TrainRunResult;
    const deps: ServeDeps = {
      queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } },
      resolve: async (prs) => ({ cars: prs.map((pr) => ({ pr, head: sha(pr), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'r' }) as Car), skipped: [] }),
      runTrain: async (cars) => { runs.push(cars[0]!.pr); t += 10_000; return res({ sentBack: [{ pr: cars[0]!.pr, why: 'combined check unmeasured' }] }); },
      ledger: (e) => { events.push(e); }, wait: async () => { ticks++; t += 10_000; }, now: () => t,
      breaker, card: (_to, body) => { cards.push(body); }, loopOwner: () => 'TRAIN-MANAGER',
      stop: () => ticks > 40,
    };
    await serveQueue(deps, trainPolicy);
    expect(cards.length).toBe(1);
    expect(events.some((e) => e.event === 'train.loop-backoff')).toBe(true);
    // without the breaker: one run per ~20 s for ~800 s ≈ 40 runs; with it: N runs then backoff 60 s, 120 s, 240 s …
    // 출처: #42858 LAND-NO-SPIN scene bound (graphs/policies/land-no-spin.yaml)
    expect(runs.length).toBeLessThan(12);
  });
});

describe('land graph decide · baseline debt · review loop · refusal next', () => {
  const pr: PrInfo = { number: 9, head: sha(9), base: 'main', draft: false, state: 'OPEN', title: 't', author: 'HAND-1', files: ['src/a.ts'] };
  const receipt = (over: Partial<Receipt> = {}): Receipt => ({ dir: '/r/9-x-aws2', head: sha(9), host: 'aws2', focused: ['src/a.test.ts'], rawDir: '/tmp/x', focusedExit: 1, grade: 'L2', ...over });
  const facts = (over: Partial<Facts>): Facts => ({ pr, receipt: receipt(), olderReceiptHead: null, focused: { pass: 10, fail: 2 }, hold: null, security: [], landedBefore: false, ...over });
  test('⑥ focused failures that all fail on main → land with a debt marker (raw readable or not)', () => {
    const fb = { mine: 2, onMain: 3, newFailures: [] };
    const a = decide(facts({ receipt: receipt({ focusedBaseline: fb }) }));
    expect(a.action).toBe('land');
    expect(a.debt).toEqual({ via: 'focused-baseline', mine: 2, onMain: 3 });
    const b = decide(facts({ receipt: receipt({ focusedBaseline: fb }), focused: 'unreadable' })); // 12-05 #42607
    expect(b.action).toBe('land');
    expect(b.debt?.via).toBe('focused-baseline');
  });
  test('a head-only failure still refuses (not baseline debt)', () => {
    const d = decide(facts({ receipt: receipt({ focusedBaseline: { mine: 2, onMain: 1, newFailures: ['(fail) x'] } }) }));
    expect(d.action).toBe('refuse');
    expect(d.cls).toBe('baseline-failing-focused');
  });
  test('⑧ review-required → next is the review loop, not the author', () => {
    expect(nextAction('review-required', pr, { landingOwner: 'TRAIN-MANAGER', fixTo: 'author' })?.owner).toBe(REVIEW_LOOP_OWNER);
  });
  test('⑦ every refused row gets next (class owner · class-less = the graph re-decides)', () => {
    expect(withRefusalNext({ pr: 9, cls: 'tsc' as const }, 'TRAIN-MANAGER', 'HAND-1').next).toEqual({ owner: 'HAND-1', action: 'tsc' });
    expect(withRefusalNext({ pr: 9, cls: 'gh-error' as const }, 'TRAIN-MANAGER', 'HAND-1').next?.owner).toBe('land-graph');
    expect(withRefusalNext({ pr: 9 }, 'TRAIN-MANAGER', undefined).next).toEqual({ owner: 'land-graph', action: 're-decide next tick' });
    const kept = { pr: 9, cls: 'tsc' as const, next: { owner: 'X', action: 'y' } };
    expect(withRefusalNext(kept, 'O', 'A')).toBe(kept);
  });
});

describe('replay (sim proof shape)', () => {
  test('a recorded 190× retarget loop · a 30× unmeasured car · repeated green shards replay to the saved counts', async () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 5, 4) + s * 1000).toISOString();
    const ev: Array<Record<string, unknown> & { at: string; event: string }> = [];
    for (let i = 0; i < 190; i++) ev.push({ at: at(i * 33), event: 'train.stack-retarget-failed', base: 42560, child: 42555 });
    for (let i = 0; i < 30; i++) {
      const commit = sha(0xb000 + i);
      ev.push({ at: at(i * 25), event: 'train.parked', pr: 42739, head: sha(42739) });
      ev.push({ at: at(i * 25 + 1), event: 'train.build', commit, main: sha(1), cars: [42739] });
      ev.push({ at: at(i * 25 + 2), event: 'train.shard', shard: 'tsc', verdict: 'green', commit });
      ev.push({ at: at(i * 25 + 3), event: 'train.shard', shard: 'ratchet', verdict: 'unmeasured', commit });
      ev.push({ at: at(i * 25 + 4), event: 'train.check', verdict: 'unmeasured', cars: [42739] });
    }
    const r = replayServe(ev, policy);
    expect(r.stack.wouldRun).toBe(policy.stack.unstackAfterFailures);
    expect(r.stack.saved).toBe(190 - policy.stack.unstackAfterFailures);
    // 출처: #42858 LAND-NO-SPIN scene bound (graphs/policies/land-no-spin.yaml)
    expect(r.unmeasured.saved).toBeGreaterThan(20);
    expect(r.unmeasured.cards).toBe(1);
    expect(r.shards.carried).toBe(29); // tsc green measured once, carried 29×
    expect(r.shards.falseCarries).toBe(0);
  });
});
