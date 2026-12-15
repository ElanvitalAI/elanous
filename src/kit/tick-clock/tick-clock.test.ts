// JUDGE-BUTLER-PRESIGN-TIME: the sign deadline is measured from the body start, every phase is timed, and the tick never passes
// its wall budget. Numbers mirror graphs/loop-agents/judge-butler/agent.yaml (tick_wall_budget_sec 1440 · tick_tail_reserve_sec 300 ·
// tick_sign_min_sec 600 · collect_budget_sec 120 · collect_hard_budget_sec 600 · brain_timeout_sec 90) and the 12-07 11:33Z
// last-tick.json measurement (body 559 s · ~14 min before the body).
import { describe, expect, test } from 'bun:test';
import { budget, tickTimeoutMs, withTickBudget, collectHardBudgetSec, createPhaseClock, signDeadlineMs, timedPorts, type TickWall } from './index.js';

const SEC = 1000; // ms per second
const T0 = 1_765_000_000_000; // arbitrary epoch ms for the process start (any fixed instant)
const WALL: TickWall = { processStartMs: T0, wallSec: 1440 /* agent.yaml tick_wall_budget_sec */, tailSec: 300 /* tick_tail_reserve_sec */, signMinSec: 600 /* tick_sign_min_sec */ };
const WALL_END = T0 + 1440 * SEC; // process start + tick_wall_budget_sec

describe('JUDGE-BUTLER-PRESIGN-TIME — sign deadline from the body start', () => {
  test('a slow pre-body (12-07: ~840 s before the body) still gives signs room from the body start, capped at the wall', () => {
    const body = T0 + 840 * SEC; // 12-07 11:33Z: ~14 min before the body
    const d = signDeadlineMs(WALL, body)!;
    expect(d).toBe(WALL_END); // body + 600 = 1440 → exactly the wall, never past it
    expect(d - body).toBe(600 * SEC); // the sign window = tick_sign_min_sec
    // the old deadline (process start + wall − tail) left only 300 s
    expect((T0 + (1440 - 300) * SEC) - body).toBe(300 * SEC); // 1440 − 300 − 840
  });

  test('the deadline moves with the body start (measured from it), between wall − tail and the wall', () => {
    const a = signDeadlineMs(WALL, T0 + 700 * SEC)!; // body at 700 s → 700 + 600 = 1300 s
    const b = signDeadlineMs(WALL, T0 + 800 * SEC)!; // body at 800 s → 800 + 600 = 1400 s
    expect(a).toBe(T0 + 1300 * SEC); // 700 + tick_sign_min_sec
    expect(b - a).toBe(100 * SEC); // 800 − 700: the deadline follows the body start
  });

  test('a fast pre-body keeps the old wall − tail deadline (never earlier) and no case passes the wall', () => {
    expect(signDeadlineMs(WALL, T0 + 60 * SEC)).toBe(T0 + 1140 * SEC); // 1440 − 300 > 60 + 600
    for (const s of [0, 300, 540, 900, 1200, 1500]) { // body starts from 0 s to past the wall (s)
      expect(signDeadlineMs(WALL, T0 + s * SEC)!).toBeLessThanOrEqual(WALL_END);
    }
  });

  test('no wall budget → no deadline · tick_sign_min_sec 0 → the old process-start deadline', () => {
    expect(signDeadlineMs({ ...WALL, wallSec: null }, T0)).toBeNull();
    expect(signDeadlineMs({ ...WALL, signMinSec: 0 }, T0 + 840 * SEC)).toBe(T0 + 1140 * SEC); // 1440 − 300
  });
});

describe('JUDGE-BUTLER-PRESIGN-TIME — collect hard budget fits the pre-body room', () => {
  const policy = { budgetSec: 120, hardBudgetSec: 600 }; // 출처: #43107 agent.yaml collect_budget_sec 120 · collect_hard_budget_sec 600
  const after = 90; // brain_timeout_sec: setup ⊕ smart before the body

  test('collect shrinks from 600 s so the body starts with sign ⊕ tail left', () => {
    const h = collectHardBudgetSec(WALL, T0 + 10 * SEC, policy, after); // 10 s of boot
    expect(h).toBe(440); // 1440 − 300 − 600 − 90 − 10
    // boot ⊕ collect ⊕ after ⊕ sign min ⊕ tail = the wall
    expect(10 + h + after + 600 + 300).toBe(1440); // 10 boot · 600 tick_sign_min_sec · 300 tail · 1440 wall
  });

  test('never above the policy hard budget, never below the soft budget, unchanged without a wall or a sign share', () => {
    expect(collectHardBudgetSec({ ...WALL, signMinSec: 60 }, T0, policy, after)).toBe(600); // room 990 > hard 600
    expect(collectHardBudgetSec(WALL, T0 + 900 * SEC, policy, after)).toBe(120); // room < 0 → soft budget floor
    expect(collectHardBudgetSec({ ...WALL, wallSec: null }, T0, policy, after)).toBe(600); // no wall → the policy number
    expect(collectHardBudgetSec({ ...WALL, signMinSec: 0 }, T0, policy, after)).toBe(600); // no sign share → the policy number
  });
});

describe('JUDGE-BUTLER-PRESIGN-TIME — per-phase timing', () => {
  test('sync ⊕ async phases accumulate seconds; ports are timed under port.<name>; a throw is still timed', async () => {
    let now = T0;
    const pc = createPhaseClock(() => now);
    pc.add('boot', 2 * SEC); // 2 s of boot
    pc.time('collect', () => { now += 330 * SEC; }); // collect 330 s
    await pc.time('body', async () => { now += 559 * SEC; }); // 12-07 measured body 559 s
    const ports = timedPorts({ sign: (_c: string) => { now += 45 * SEC; return 'ok'; }, merged: new Set<number>() }, pc, ['sign', 'runEvidence']); // one sign 45 s
    expect(ports.sign('V-1')).toBe('ok');
    expect(ports.sign('V-2')).toBe('ok');
    expect('runEvidence' in ports).toBe(false); // absent port stays absent
    expect(() => pc.time('inbox', () => { now += 1500; throw new Error('x'); })).toThrow('x'); // 1.5 s then throws
    expect(pc.phases()).toEqual({ boot: 2, collect: 330, body: 559, 'port.sign': 90, inbox: 1.5 }); // 2 × 45 s signs
  });
});

test('nested calls keep the outer deadline and reconstruct saved progress', () => {
  let now = T0;
  let saved: string[] | undefined;
  const options = { clock: () => now, load: () => saved, save: (state: string[]) => { saved = state; } };
  const policy = { tick_budget_sec: 10 }; // fixture wall budget
  const tick = budget('tick_budget_sec', policy, options);
  now += 8 * SEC; // fixture elapsed before the call
  const nested = budget('tick_budget_sec', policy, options);
  expect(withTickBudget(tick, () => withTickBudget(nested, () => tickTimeoutMs(5 * SEC)))).toBe(2 * SEC);
  tick.checkpoint(['cell-a']);
  expect(nested.resumeFrom()).toEqual(['cell-a']);
  now += 2 * SEC;
  expect(tick.hasTime()).toBe(false);
  expect(tick.timeoutMs()).toBe(0);
});
