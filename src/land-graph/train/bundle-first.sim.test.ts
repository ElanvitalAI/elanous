// TRAIN-BUNDLE-FIRST scenes (대표 12-07 11:0x «한 번에 착지가 이뤄져야 하는데 그래서 속도가 안 난다») — the real graphs/land/train.yaml
// run by the graph runner over fake shard ports, with the SHIPPED land-train.yaml («after») against the same policy with the v1 knobs
// («before»: isolate.mode split · no infra red · no host red streak · no keep-bundle). Pool = 6 hosts, one spot host preempted once.
//   ① 12 cars · 1 car really red · 1 host (msb1) red on every ratchet shard → after: 11 land, the red car is the only culprit, in
//      fewer serial check rounds · before: the host red is blamed on cars (wrong culprits) and the bundle is split down to one car
//   ② a red shard whose output is an infra fact (SIGTERM) → unmeasured, re-hosted, the bundle stays and lands as one train
//   ③ an unmeasured train keeps its cars together once (next hosts) before they go back
//   ④ KPI: cars per landing train ⊕ one-car share from the run ledger
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runLandTrain, type PoolHost, type ShardResult, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, prefixLengths, prefixOutcome, trainBundleKpi, type Car, type LandTrainPolicy } from './plan.js';

const ROOT = resolve(import.meta.dir, '../../..');
const AFTER = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
const BEFORE: LandTrainPolicy = { ...AFTER, isolate: { ...AFTER.isolate, mode: 'split' }, check: { ...AFTER.check, infraRed: [], hostRedStreak: 0, unmeasuredKeepBundle: 0, recheckNextHosts: false, unmeasuredLands: false } };
const sha = (n: number) => n.toString(16).padStart(40, '0');
// scene-class cars (tests / sims): a 12-car train is one class-legal bundle (classes.scene.max_cars 12)
const car = (pr: number): Car => ({ pr, head: sha(pr), files: [`src/ux-sim/bundle/${pr}.test.ts`], changedLines: 80, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-sim` });
const POOL: PoolHost[] = ['msb1', 'aws2', 'minim5', 'mbp', 'gcp3', 'spot-a'].map((host) => ({ host, spot: host.startsWith('spot') }));
// 출처: 12-07 train.jsonl — a shard takes minutes; the sim sleeps this many ms per shard so parallel shards overlap in wall time
const SHARD_MS = 5;

interface Scene { bad?: ReadonlySet<number>; redHost?: string; infraOnce?: string; unmeasuredRatchet?: number; history?: Record<string, unknown>[] }
function world(s: Scene) {
  let main = 1; let preempted = false; let infraDone = false; let unmeasuredLeft = s.unmeasuredRatchet ?? 0;
  const ledger: Record<string, unknown>[] = []; const lands: number[] = []; let shardRuns = 0;
  const ports: TrainPorts = {
    async main() { return sha(0xa000 + main); },
    async build(_m, cars) { return { commit: sha(0xb000 + cars.map((c) => c.pr).reduce((a, b) => a * 31 + b, 7) % 0xfff), merged: [...cars], conflicts: [] }; },
    async check() { return { verdict: 'green', detail: 'main green', signature: '' }; },
    async land(c) { lands.push(c.pr); main++; return { landed: true, detail: 'sim land', mergeSha: sha(0xa000 + main) }; },
    now: () => Date.now(),
    ledger: (e) => { ledger.push({ at: new Date().toISOString(), ...e }); },
    history: () => s.history ?? [],
    shards: {
      pool: async () => POOL,
      run: async (kind, host, _c, _m, cars): Promise<ShardResult> => {
        shardRuns++;
        await new Promise((r) => setTimeout(r, SHARD_MS));
        if (host.spot && !preempted) { preempted = true; return { verdict: 'preempted', detail: 'spot preempted' }; }
        if (kind === 'ratchet' && unmeasuredLeft > 0) { unmeasuredLeft--; return { verdict: 'unmeasured', detail: 'ssh lost' }; }
        if (s.infraOnce && !infraDone && kind === 'ratchet') { infraDone = true; return { verdict: 'red', detail: s.infraOnce }; }
        if (s.redHost && host.host === s.redHost && kind === 'ratchet') return { verdict: 'red', detail: 'RATCHET_TEST error: script "test:deterministic" exited with code 1', signature: 'ratchet:host' };
        const b = cars.find((c) => s.bad?.has(c.pr));
        return b ? { verdict: 'red', detail: `TSC_ERR in #${b.pr}`, signature: `tsc:${b.pr}`, failingFiles: [] } : { verdict: 'green', detail: 'green' };
      },
    },
  };
  return { ports, ledger, lands, shardRuns: () => shardRuns };
}
async function run(queue: Car[], policy: LandTrainPolicy, s: Scene) {
  const root = mkdtempSync(join(tmpdir(), 'bundle-first-'));
  try {
    const w = world(s);
    const t0 = Date.now();
    const res = await runLandTrain(queue, w.ports, policy, { root });
    const ms = Date.now() - t0;
    // serial check rounds: one per combined check outside a prefix search ⊕ one per prefix search (its probes run at once)
    const rounds = w.ledger.filter((e) => (e.event === 'train.check' && !e.prefix) || e.event === 'train.prefix').length;
    return { res, ms, rounds, lands: [...w.lands].sort((a, b) => a - b), ledger: w.ledger, shardRuns: w.shardRuns() };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const twelve = () => Array.from({ length: 12 }, (_, i) => car(1201 + i));
// msb1's last ratchet shards were red (12-07: ratchet@msb1 red 69 of 138)
const msb1Red = Array.from({ length: 3 }, () => ({ event: 'train.shard', shard: 'ratchet', host: 'msb1', verdict: 'red' }));

describe('TRAIN-BUNDLE-FIRST (shipped policy · real graph · 6 hosts)', () => {
  test('pure core: prefix lengths and the longest green prefix', () => {
    expect([prefixLengths(12), prefixLengths(8), prefixLengths(3), prefixLengths(2), prefixLengths(1)]).toEqual([[6, 3, 2, 1], [4, 2, 1], [2, 1], [1], []]);
    expect(prefixOutcome(12, [{ len: 6, verdict: 'red' }, { len: 3, verdict: 'green' }, { len: 2, verdict: 'green' }, { len: 1, verdict: 'green' }])).toEqual({ green: 3, redAbove: 6, soloRed: false });
    expect(prefixOutcome(4, [{ len: 2, verdict: 'red' }, { len: 1, verdict: 'red' }])).toEqual({ green: 0, redAbove: 1, soloRed: true });
    expect(prefixOutcome(8, [{ len: 4, verdict: 'green' }, { len: 2, verdict: 'green' }, { len: 1, verdict: 'unmeasured' }])).toEqual({ green: 4, redAbove: 8, soloRed: false });
  });

  test('① 12 cars · 1 really red · msb1 red on every ratchet → after: 11 land, one culprit, fewer rounds · before: wrong culprits', async () => {
    const scene: Scene = { bad: new Set([1207]), redHost: 'msb1', history: msb1Red };
    const before = await run(twelve(), BEFORE, scene);
    const after = await run(twelve(), AFTER, scene);
    console.log(`[bundle-first ①] before: lands ${before.lands.length} · culprits ${before.res.culprits.map((c) => c.pr)} · rounds ${before.rounds} · ${before.ms} ms · shards ${before.shardRuns}`
      + ` | after: lands ${after.lands.length} · culprits ${after.res.culprits.map((c) => c.pr)} · rounds ${after.rounds} · ${after.ms} ms · shards ${after.shardRuns}`);
    expect(after.lands).toEqual(twelve().map((c) => c.pr).filter((pr) => pr !== 1207));
    expect(after.res.culprits.map((c) => c.pr)).toEqual([1207]);
    expect(after.ledger.some((e) => e.event === 'train.shard-confirm' && e.from === 'msb1')).toBe(true);
    expect(after.ledger.some((e) => e.event === 'train.prefix')).toBe(true);
    // before: the host red splits the bundle and blames cars that are not red (or holds them) — fewer lands
    expect(before.lands.length).toBeLessThan(after.lands.length);
    expect(after.rounds).toBeLessThan(before.rounds);
  }, 60_000); // the v1 run is 23 serial rounds of sleeping shards — a loaded host passes 5 s (the bun default)

  test('② an infra red (SIGTERM) is unmeasured → re-hosted · the 12-car bundle lands as ONE train', async () => {
    const scene: Scene = { infraOnce: 'RATCHET_TEST error: script "test:deterministic" was terminated by signal SIGTERM (Polite quit request)' };
    const after = await run(twelve(), AFTER, scene);
    expect(after.lands.length).toBe(12);
    expect(after.ledger.filter((e) => e.event === 'train.check' && e.verdict === 'green').map((e) => (e.cars as number[]).length)).toEqual([12]);
    expect(after.ledger.some((e) => e.event === 'train.shard-infra-red')).toBe(true);
    const before = await run(twelve(), BEFORE, scene);
    // v1: the SIGTERM red split the bundle into halves (two landing trains for the same 12 cars)
    expect(before.ledger.filter((e) => e.event === 'train.check' && e.verdict === 'green').map((e) => (e.cars as number[]).length)).toEqual([6, 6]);
  });

  test('③ an unmeasured check (ratchet unmeasured on two hosts) keeps the bundle once on the next hosts — it lands as one train', async () => {
    const after = await run(twelve(), AFTER, { unmeasuredRatchet: 2 });
    expect([after.lands.length, after.res.sentBack]).toEqual([12, []]);
    expect(after.ledger.filter((e) => e.event === 'train.unmeasured-again').length).toBe(1);
    const before = await run(twelve(), BEFORE, { unmeasuredRatchet: 2 });
    expect([before.lands.length, before.res.sentBack.length]).toEqual([0, 12]); // v1: the whole bundle went back to the queue
  });

  test('⑤ the host red streak counts the current red (host_red_streak 2 = one earlier red ⊕ this one)', async () => {
    // one earlier msb1 ratchet red ⊕ this one = streak 2 → confirmed elsewhere → green → 12 land in one train
    const one = await run(twelve(), AFTER, { redHost: 'msb1', history: msb1Red.slice(0, 1) });
    expect([one.lands.length, one.ledger.filter((e) => e.event === 'train.shard-confirm').length > 0]).toEqual([12, true]);
    const none = await run(twelve(), AFTER, { redHost: 'msb1', history: [] });
    // first red on msb1 with no earlier red: no streak yet → the first combined check is red (the prefix search takes over)
    expect([one.ledger.find((e) => e.event === 'train.check')!.verdict, none.ledger.find((e) => e.event === 'train.check')!.verdict]).toEqual(['green', 'red']);
  });

  test('⑥ a solo car red only on its first host is re-checked on the NEXT hosts → lands (no «not clearly the car» HOLD)', async () => {
    // no streak history: the first msb1 ratchet red is a plain red · the solo re-check moves to the next pool hosts
    const after = await run([car(1301)], AFTER, { redHost: 'msb1', history: [] });
    expect([after.lands, after.res.sentBack]).toEqual([[1301], []]);
    const before = await run([car(1301)], BEFORE, { redHost: 'msb1', history: [] });
    expect(before.lands).toEqual([]);   // v1: re-checked on the same hosts → red again → culprit / HOLD
  }, 60_000);

  test('⑦ a moved re-check on a pool of 3 hosts × 3 shards really moves every shard (no wrap onto the same placement)', async () => {
    const small: LandTrainPolicy = { ...AFTER, check: { ...AFTER.check, shards: ['ratchet', 'tsc', 'isolation'] } };
    const hosts: string[] = [];
    const w = world({ redHost: 'msb1', history: [] });
    const pool3 = POOL.slice(0, 3);
    w.ports.shards = { pool: async () => pool3, run: async (kind, host, c, m, cars) => { hosts.push(`${kind}@${host.host}`); return (await world({ redHost: 'msb1' }).ports.shards!.run(kind, host, c, m, cars)); } };
    const root = mkdtempSync(join(tmpdir(), 'bundle-first-'));
    try { await runLandTrain([{ ...car(1401), files: ['src/x/1401.ts'] }], w.ports, small, { root }); } finally { rmSync(root, { recursive: true, force: true }); }
    // first check ratchet@msb1 (red) · the solo re-check moves: ratchet is no longer on msb1
    expect(hosts[0]).toBe('ratchet@msb1');
    expect(hosts.slice(3).filter((h) => h.startsWith('ratchet'))[0]).not.toBe('ratchet@msb1');
    expect(w.lands).toEqual([1401]);
  }, 60_000);

  test('④ KPI: cars per landing train ⊕ one-car share (green checks whose cars actually landed · window)', () => {
    const T = Date.parse('2026-12-07T02:00:00Z');
    const at = (m: number) => new Date(T - m * 60_000).toISOString();
    const rows = [
      { at: at(90), event: 'train.check', train: 1, verdict: 'green', cars: [1, 2, 3] },                     // outside 1h
      { at: at(90), event: 'train.landed', train: 1, pr: 1 },
      { at: at(50), event: 'train.check', train: 2, verdict: 'green', cars: [4] },
      { at: at(50), event: 'train.landed', train: 2, pr: 4 },
      { at: at(40), event: 'train.check', train: 3, verdict: 'red', cars: [5, 6, 7, 8] },
      { at: at(35), event: 'train.check', train: 4, verdict: 'green', cars: [9, 10] },                       // land refused → no landing
      { at: at(30), event: 'train.check', train: 5, verdict: 'green', cars: Array.from({ length: 11 }, (_, i) => 20 + i) },
      ...Array.from({ length: 10 }, (_, i) => ({ at: at(29), event: 'train.landed', train: 5, pr: 20 + i })), // 10 of 11 landed
      // another run reuses train id 4: car 9 is checked again (the first green did not land it) · its land belongs to the new check
      { at: at(20), event: 'train.check', train: 4, verdict: 'red', cars: [9] },
      { at: at(19), event: 'train.landed', train: 4, pr: 9 },
      // two runs at once, both with a train 6: run B's land of car 40 never counts for run A's green check
      { at: at(15), event: 'train.check', run: 'A', train: 6, verdict: 'green', cars: [40, 41] },
      { at: at(14), event: 'train.landed', run: 'B', train: 6, pr: 40 },
      // run C checks car 41 meanwhile (red) — it does not close run A's car 41, which A then lands
      { at: at(13), event: 'train.check', run: 'C', train: 1, verdict: 'red', cars: [41] },
      { at: at(12), event: 'train.landed', run: 'A', train: 6, pr: 41 },
    ];
    expect(trainBundleKpi(rows, T - 3_600_000)).toEqual({ landingTrains: 3, carsPerLanding: 4, soloShare: 0.67, checks: 7 });
    expect(AFTER.kpi?.carsPerLandingMin).toBe(8);
  });
});
