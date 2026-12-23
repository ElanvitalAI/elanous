// LAND/TRAIN-PRETSC-ONE-CAR-NOT-BLOCK (P0 · OP 12-09) — one car's freshness pre-tsc must not hold the whole train.
// Live incident 12-09 03:27 KST: a 6-car set waited 25 min in the freshness stage on ONE car's pre-tsc (#44306 · 962 s against
// pretsc_timeout_sec 600 — the runner ignored SIGTERM) and #43408's pre-tsc ran 631 s to rc=124 before the train could compose.
// The stage now runs each car's pre-tsc under its own wall cap (the policy value) and side by side: a car whose pre-tsc does not
// answer in time — or answers rc=124 — parks alone with reason «pretsc-timeout» (retry after backoff) and the rest depart.
// 세 얼굴: 관측 = train.jsonl `train.pretsc-timeout` ⊕ `train.hold` · 판단 근거 = freshness.pretsc_timeout_sec · 수복과 인계 = 그
//          차량만 park(backoff 재시도) · 나머지 차량은 같은 틱에 합성·출발.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';
import { sh } from './live.js';

const source = readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8');
// the shipped policy (stale_action: refresh) with a 1 s pre-tsc cap so the scene runs in real time
const policy = parseLandTrainPolicy(source.replace(/pretsc_timeout_sec: \d+/, 'pretsc_timeout_sec: 1'));
// UNMEASURED-DOES-NOT-HOLD: a park for a missing result is the switched-off way now · the shipped way is land/UNMEASURED-DOES-NOT-HOLD-PRE-CHECK-TIMEOUT.
policy.check.unmeasuredLands = false;
const cars: Car[] = [44306, 44389, 44322, 44281].map((pr) => ({ pr, head: `h${pr}`, files: [`src/demo/${pr}.ts`], changedLines: 40, priorRefusals: 0, receipt: 'GREEN' }));
const [stuck, ...rest] = cars.map(c => c.pr) as [number, ...number[]];

async function scene(pretsc: (car: Car) => Promise<{ verdict: 'green' | 'red' | 'unmeasured'; detail: string }>) {
  let main = 0;
  const ledger: Record<string, unknown>[] = [];
  const started: number[] = [];
  const ports: TrainPorts = {
    now: () => Date.now(),
    async main() { return String(main); },
    async build(base, cs) { return { commit: `${base}+${cs.map(c => c.head).join('+')}`, merged: [...cs], conflicts: [] }; },
    async check() { return { verdict: 'green', detail: 'green' }; },
    async land() { main++; return { landed: true, detail: 'landed', mergeSha: String(main) }; },
    ledger: e => ledger.push(e),
    freshness: {
      // every car is behind and touched → refresh → pre-tsc (the 12-09 set: stale-refresh on the hub car)
      async inspect() { return { base: 'base', behind: 33, ageH: 2.5, conflict: false, touched: 1 }; },
      async pretsc(car) { started.push(car.pr); return pretsc(car); },
      divert: () => { throw new Error('no divert expected'); },
    },
  };
  const root = mkdtempSync(join(tmpdir(), 'train-pretsc-one-car-'));
  const t0 = Date.now();
  try {
    const result = await runLandTrain(cars, ports, policy, { root });
    return { result, ledger, started, sec: (Date.now() - t0) / 1000 };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a pre-tsc that never answers parks only its car (pretsc-timeout) · the rest depart within the cap', async () => {
  const s = await scene((car) => car.pr === stuck ? new Promise(() => { /* the runner ignores SIGTERM */ }) : Promise.resolve({ verdict: 'green', detail: 'merged green' }));
  expect(s.result.status).toBe('done');
  expect(s.result.landed.map(l => l.pr)).toEqual(rest);
  expect(s.result.sentBack).toMatchObject([{ pr: stuck, park: { head: `h${stuck}`, backoff: true, transport: true } }]);
  expect(s.result.sentBack[0]!.why).toStartWith('pretsc-timeout');
  expect(s.ledger.filter(e => e.event === 'train.pretsc-timeout').map(e => e.pr)).toEqual([stuck]);
  // side by side: every car's pre-tsc started before the stuck one's cap ran out, and the stage waited one cap, not one per car
  expect(s.started.sort()).toEqual([...cars.map(c => c.pr)].sort());
  expect(s.sec).toBeLessThan(3);
});

test('rc=124 from the runner (its own wall cap) is the same pretsc-timeout park — never a red, never the whole train', async () => {
  const s = await scene(async (car) => car.pr === stuck ? { verdict: 'unmeasured', detail: 'pre-tsc@msb1 rc=124 · ' } : { verdict: 'green', detail: 'merged green' });
  expect(s.result.landed.map(l => l.pr)).toEqual(rest);
  expect(s.result.sentBack.map(b => [b.pr, b.why.split(' ')[0]])).toEqual([[stuck, 'pretsc-timeout']]);
});

test('host shortage (no free tsc slot) parks only that car with its own reason · the rest depart', async () => {
  const s = await scene(async (car) => car.pr === stuck ? { verdict: 'unmeasured', detail: 'no host with tsc memory · pre-tsc@- rc=2 · reason=no-free-slot' } : { verdict: 'green', detail: 'merged green' });
  expect(s.result.landed.map(l => l.pr)).toEqual(rest);
  expect(s.result.sentBack.map(b => b.pr)).toEqual([stuck]);
  expect(s.result.sentBack[0]!.why).toContain('freshness pre-tsc unmeasured');
});

test('edge: every car times out → none boards, each parks alone, the stage still ends at one cap', async () => {
  const s = await scene(() => new Promise(() => { /* all stuck */ }));
  expect(s.result.landed.map(l => l.pr)).toEqual([]);
  expect(s.result.sentBack.map(b => b.pr).sort()).toEqual(cars.map(c => c.pr).sort());
  expect(s.sec).toBeLessThan(3);
});

test('live runner cap: a child that ignores SIGTERM is killed and answers rc=124 (not after it finishes)', async () => {
  const t0 = Date.now();
  const r = await sh('zsh', ['-c', 'trap "" TERM; sleep 30; echo late'], { timeoutMs: 300, killGraceMs: 300 });
  expect(r.rc).toBe(124);
  expect(r.out).not.toContain('late');
  expect((Date.now() - t0) / 1000).toBeLessThan(5);
});
