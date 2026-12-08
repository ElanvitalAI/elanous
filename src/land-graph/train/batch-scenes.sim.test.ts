// LAND-TRAIN-BATCH-RESTORE scenes (대표 12-06 12:0x «묶음 열차도 시뮬레이션 충분히») — the real graphs/land/train.yaml run by the graph
// runner over fake ports, with the SHIPPED land-train.yaml and train-situations.yaml. Ten scenes; every expectation is a literal.
//   ① old unmeasured history ⊕ green now → one train of 8        ② 1 RED of 8 → the culprit only, 7 land
//   ③ a chain released together → one train, parent before child  ④ a middle chain PR RED → its descendant waits, unrelated lands
//   ⑤ a hub PR rides alone · a security car with a FAIL review is held, the rest lands
//   ⑥ two PRs on the same file → two trains (serial)              ⑦ main moves before the land → lands on the checked receipt, 1 check
//   ⑧ a queue of 6 lines → ONE pick takes all 6                    ⑨ the knob fires on a measured spike and is gone the run it clears
//   ⑩ a host the ledger rules out never gets a shard
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from './adapt.js';
import { runLandTrain, type PoolHost, type ReviewResult, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';
import { pickTrain, type QueueLine, type QueueStore, type ServeDeps } from './queue.js';
import { rankHostsByCapacity } from '../../kit/resource-facts/capacity.js';

const ROOT = resolve(import.meta.dir, '../../..');
const POLICY = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
const SIT = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8'));
// 출처: #42935 — 1분(ms) · 시뮬 시계 단위
const MIN = 60_000;
const sha = (n: number) => n.toString(16).padStart(40, '0');
const car = (pr: number, files: string[], extra: Partial<Car> = {}): Car =>
  ({ pr, head: sha(pr), files, changedLines: 150, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-sim`, ...extra });

interface WorldOpts { bad?: ReadonlySet<number>; history?: Record<string, unknown>[]; revision?: string; /** another lane lands first: main moves */ mainMovesBeforeLand?: boolean;
  /** main is rewritten (not a descendant of the checked main) before the land */ mainRewrittenBeforeLand?: boolean;
  security?: Record<number, ReviewResult>; postLand?: boolean; pool?: PoolHost[]; t0?: number }
/** red iff a bad car rides — directly or inside a car's stack ancestry (a child carries its parent's changes) */
function world(o: WorldOpts = {}) {
  let main = 1; let clock = o.t0 ?? 0;
  // main history (the ancestors of the current main) — op-direct-land-v2 lands only on a receipt whose main is an ancestor
  const history = new Set<string>([sha(0xa000 + 1)]);
  const lands: number[] = []; const checks: number[][] = []; const shards: string[] = []; const ledger: Record<string, unknown>[] = []; const receiptMains: string[] = [];
  const parent = new Map<number, number | undefined>();
  const tainted = (c: Car): boolean => { for (let p: number | undefined = c.pr, n = 0; p !== undefined && n < 32; p = parent.get(p), n++) if (o.bad?.has(p)) return true; return false; };
  const verdict = (cars: readonly Car[]) => { const b = cars.find(tainted); return b ? { verdict: 'red' as const, detail: `TSC_ERR in #${b.pr}`, signature: `tsc:${b.pr}` } : { verdict: 'green' as const, detail: 'sim green', signature: '' }; };
  const ports: TrainPorts = {
    async main() { return sha(0xa000 + main); },
    async build(_m, cars) { for (const c of cars) parent.set(c.pr, c.stackParent); return { commit: sha(0xb000 + checks.length), merged: [...cars], conflicts: [] }; },
    async check(_c, _m, cars) { checks.push(cars.map((c) => c.pr)); clock += 5 * MIN; return verdict(cars); },
    async land(c, receipt) {
      if (o.mainMovesBeforeLand) { main += 1; history.add(sha(0xa000 + main)); }
      if (o.mainRewrittenBeforeLand) { main += 100; history.clear(); history.add(sha(0xa000 + main)); }
      receiptMains.push(receipt.main);
      if (!history.has(receipt.main)) return { landed: false, detail: 'STOP receipt main is not an ancestor of main (force-moved)' };
      lands.push(c.pr); main++; history.add(sha(0xa000 + main)); clock += MIN; return { landed: true, detail: 'sim land', mergeSha: sha(0xa000 + main) };
    },
    now: () => clock,
    ledger: (e) => { ledger.push({ at: new Date(clock).toISOString(), ...e }); },
    situations: () => SIT,
    history: () => o.history ?? [],
    ...(o.revision !== undefined ? { codeRevision: () => o.revision! } : {}),
  };
  if (o.pool) ports.shards = { pool: async () => o.pool!, run: async (kind, host, _c, _m, cars) => { shards.push(`${kind}@${host.host}`); return verdict(cars); } };
  const reviewCalls: number[] = [];
  if (o.security) {
    const sec = o.security;
    ports.securityRequired = (c) => Object.hasOwn(sec, c.pr);
    ports.review = async (c) => { reviewCalls.push(c.pr); return sec[c.pr]!; };
    ports.requestFix = () => {};
  }
  const { postLand } = o;
  if (postLand !== undefined) ports.postLand = () => postLand;
  return { ports, lands, checks, shards, ledger, receiptMains, reviewCalls, mainNow: () => sha(0xa000 + main) };
}
const run = async (queue: Car[], o: WorldOpts = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'train-scene-'));
  try { const w = world(o); const res = await runLandTrain(queue, w.ports, POLICY, { root }); return { res, ...w }; }
  finally { rmSync(root, { recursive: true, force: true }); }
};
const ids = (xs: { pr: number }[]) => xs.map((x) => x.pr).sort((a, b) => a - b);

describe('batch train scenes (shipped policy · real graph)', () => {
  test('① old unmeasured history ⊕ green now → ONE train of 8 · no knob', async () => {
    const T = Date.parse('2026-12-06T03:00:00Z');
    const history = [
      ...Array.from({ length: 28 }, (_, i) => ({ at: new Date(T - 100 * MIN + i * MIN).toISOString(), event: 'train.check', verdict: 'unmeasured', rev: 'old' })),
      ...Array.from({ length: 4 }, (_, i) => ({ at: new Date(T - 20 * MIN + i * MIN).toISOString(), event: 'train.check', verdict: 'green', rev: 'new' })),
    ];
    const { res, checks, lands, ledger } = await run(Array.from({ length: 8 }, (_, i) => car(101 + i, [`src/a${i}/x.ts`])), { history, revision: 'new', t0: T });
    expect([res.status, checks.length, checks[0]!.length, lands]).toEqual(['done', 1, 8, [101, 102, 103, 104, 105, 106, 107, 108]]);
    expect(ledger.filter((e) => e.event === 'train.adapt')).toEqual([]);
  });

  test('② one RED of 8 → only the culprit leaves · 7 land', async () => {
    const { res, lands } = await run(Array.from({ length: 8 }, (_, i) => car(201 + i, [`src/b${i}/x.ts`])), { bad: new Set([205]) });
    expect([res.status, lands.sort(), ids(res.culprits)]).toEqual(['done', [201, 202, 203, 204, 206, 207, 208], [205]]);
  });

  test('③ a released chain rides one train, parent before child', async () => {
    const chain = [car(301, ['src/c/a.ts']), car(302, ['src/c/a.ts', 'src/c/b.ts'], { stackParent: 301 }), car(303, ['src/c/a.ts', 'src/c/b.ts', 'src/c/c.ts'], { stackParent: 302 }),
      car(304, ['src/c/a.ts', 'src/c/b.ts', 'src/c/c.ts', 'src/c/d.ts'], { stackParent: 303 })];
    const { res, checks, lands } = await run(chain);
    expect([res.status, checks.length, lands]).toEqual(['done', 1, [301, 302, 303, 304]]);
  });

  test('④ a middle chain PR RED → it is the culprit · its descendant waits (not blamed) · the parent and an unrelated PR land', async () => {
    const q = [car(401, ['src/d/a.ts']), car(402, ['src/d/a.ts', 'src/d/b.ts'], { stackParent: 401 }), car(403, ['src/d/a.ts', 'src/d/b.ts', 'src/d/c.ts'], { stackParent: 402 }), car(409, ['src/u/x.ts'])];
    const { res, lands } = await run(q, { bad: new Set([402]) });
    expect([res.status, lands.sort(), ids(res.culprits)]).toEqual(['done', [401, 409], [402]]);
    expect(ids(res.sentBack)).toEqual([403]);
  });

  test('⑤ a hub PR rides alone · a security car with a FAIL review is held, the others land', async () => {
    const hub = await run([car(501, ['src/e/x.ts']), car(502, ['src/graph-runner/runner.ts']), car(503, ['src/e/y.ts'])]);
    expect(hub.checks.map((c) => c.sort((a, b) => a - b))).toEqual([[501, 503], [502]]);
    const sec = await run([car(511, ['src/f/x.ts']), car(512, ['src/auth/login.ts']), car(513, ['src/f/y.ts'])],
      { security: { 512: { verdict: 'FAIL', securityFindings: ['token leak'], findings: [] } } });
    expect([sec.lands.sort(), sec.res.sentBack.map((s) => s.pr).includes(512) || sec.res.human.map((h) => h.pr).includes(512)]).toEqual([[511, 513], true]);
  });

  test('SEC4-POST-LAND-A: one security car without a verdict and three ordinary cars land without a hold', async () => {
    const secure = car(521, ['src/auth/login.ts']);
    const queue = [secure, car(522, ['src/f/x.ts']), car(523, ['src/f/y.ts']), car(524, ['src/f/z.ts'])];
    const security = { 521: { verdict: 'none', securityFindings: [], findings: [] } } satisfies Record<number, ReviewResult>;
    const t0 = Date.parse('2026-12-07T12:48:00Z');
    const active = await run(queue, { security, postLand: true, t0 });
    expect(active.lands.sort()).toEqual([521, 522, 523, 524]);
    expect(active.res.sentBack).toEqual([]);
    expect(active.reviewCalls).toEqual([]);
    expect(active.ledger.filter((row) => row.event === 'train.review-skipped')).toEqual([
      { at: '2026-12-07T12:48:00.000Z', event: 'train.review-skipped', pr: 521, head: secure.head,
        why: 'post-land security review (security-review.yaml)' },
    ]);

    for (const postLand of [false, undefined]) {
      const blocking = await run(queue, { security, postLand, t0 });
      expect(blocking.lands.sort()).toEqual([522, 523, 524]);
      expect(blocking.reviewCalls).toEqual([521]);
      expect(blocking.res.sentBack).toMatchObject([{ pr: 521, park: { head: secure.head, backoff: true } }]);
      expect(blocking.ledger.filter((row) => row.event === 'train.review-skipped')).toEqual([]);
    }
  });

  test('⑥ two PRs on the same file → two trains (serial) · both land', async () => {
    const { checks, lands } = await run([car(601, ['src/g/same.ts']), car(602, ['src/g/same.ts', 'src/g/b.ts'])]);
    expect([checks, lands]).toEqual([[[601], [602]], [601, 602]]);
  });

  test('⑦ main moves (another lane lands) between the check and each land → both land on the receipt of the CHECKED main · one check', async () => {
    const w = await run([car(701, ['src/h/a.ts']), car(702, ['src/h/b.ts'])], { mainMovesBeforeLand: true });
    const checked = sha(0xa000 + 1);
    expect([w.checks.length, w.lands, w.receiptMains]).toEqual([1, [701, 702], [checked, checked]]);
    expect(w.mainNow()).not.toBe(checked);   // main really moved under the train (the receipt main is still an ancestor → valid)
    // main rewritten under the train: the checked main is no ancestor → the land refuses the receipt · nothing lands on it
    const r = await run([car(711, ['src/h/c.ts'])], { mainRewrittenBeforeLand: true });
    expect([r.lands, r.receiptMains]).toEqual([[], [checked]]);
    expect(r.res.landed).toEqual([]);
  });

  test('③b a stacked child never boards while its parent is in another train or not landed · after the parent landed it may', async () => {
    let lines: QueueLine[] = [{ pr: 312, note: 'stack-parent:#311 · stack: base #311 rides in front' }, { pr: 399, note: '' }];
    const queue: QueueStore = { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } };
    let landed: boolean | null = false;
    const deps = { queue, resolve: async (prs: readonly number[]) => ({ cars: prs.map((pr) => car(pr, [`src/s/${pr}.ts`])), skipped: [] }), ledger: () => {}, landed: () => landed } as unknown as ServeDeps;
    expect((await pickTrain(deps, POLICY, new Set(), new Set([311]))).map((c) => c.pr)).toEqual([399]);   // parent in flight
    lines = [{ pr: 312, note: 'stack-parent:#311' }];
    expect((await pickTrain(deps, POLICY, new Set(), new Set())).map((c) => c.pr)).toEqual([]);         // parent not landed (parked)
    landed = true;
    expect((await pickTrain(deps, POLICY, new Set(), new Set())).map((c) => c.pr)).toEqual([312]);      // parent landed
    // the parent is in the window but cannot board (files unmeasured) → the child waits too, a grandchild with it
    landed = false;
    lines = [{ pr: 321, note: '' }, { pr: 322, note: 'stack-parent:#321' }, { pr: 323, note: 'stack-parent:#322' }, { pr: 398, note: '' }];
    const deps2 = { ...deps, resolve: async (prs: readonly number[]) => ({ cars: prs.map((pr) => (pr === 321 ? { ...car(pr, []), files: null } : car(pr, [`src/s/${pr}.ts`]))), skipped: [] }) } as unknown as ServeDeps;
    expect((await pickTrain(deps2, POLICY, new Set(), new Set())).map((c) => c.pr)).toEqual([398]);
  });

  test('⑧ a queue with 6 lines → ONE pick takes all 6', async () => {
    let lines: QueueLine[] = Array.from({ length: 6 }, (_, i) => ({ pr: 801 + i, note: '' }));
    const queue: QueueStore = { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } };
    const deps = { queue, resolve: async (prs: readonly number[]) => ({ cars: prs.map((pr) => car(pr, [`src/i/${pr}.ts`])), skipped: [] }), ledger: () => {} } as unknown as ServeDeps;
    const train = await pickTrain(deps, POLICY, new Set(), new Set());
    expect([train.map((c) => c.pr), lines]).toEqual([[801, 802, 803, 804, 805, 806], []]);
  });

  test('⑨ a measured unmeasured spike under the running code fires the knob · the next run with green checks does not', async () => {
    const T = Date.parse('2026-12-06T04:00:00Z');
    const spike = Array.from({ length: 5 }, (_, i) => ({ at: new Date(T - 10 * MIN + i * MIN).toISOString(), event: 'train.check', verdict: 'unmeasured', rev: 'new' }));
    const a = await run([car(901, ['src/j/a.ts'])], { history: spike, revision: 'new', t0: T });
    expect(a.ledger.filter((e) => e.event === 'train.adapt').map((e) => `${e.situation}:${e.to}`)).toEqual(['unmeasured-high:0.85']);
    const cleared = [...spike, ...Array.from({ length: 12 }, (_, i) => ({ at: new Date(T + i * MIN).toISOString(), event: 'train.check', verdict: 'green', rev: 'new' }))];
    const b = await run([car(902, ['src/j/b.ts'])], { history: cleared, revision: 'new', t0: T + 15 * MIN });
    expect(b.ledger.filter((e) => e.event === 'train.adapt')).toEqual([]);
    expect(POLICY.train.targetGreen).toBe(0.8);
  });

  test('⑩ a host the ledger rules out never gets a shard — the pool is the ledger ranking', async () => {
    const pol = { minFreeCores: 2, maxLoadPerCpu: 0.9, maxFactAgeMin: 10 };
    const ranked = rankHostsByCapacity([{ host: 'msb1', health: 'unhealthy' }, { host: 'mbp', health: 'healthy' }], pol, 0).ordered;
    expect(ranked).toEqual(['mbp']);
    const w = await run([car(1001, ['src/k/a.ts'])], { pool: ranked.map((host) => ({ host, spot: false })) });
    expect([w.lands, [...new Set(w.shards.map((s) => s.split('@')[1]))]]).toEqual([[1001], ['mbp']]);
  });
});
