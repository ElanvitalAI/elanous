// LOOP-TICK-BUDGET-INCREMENTAL sim scene (12-09 review-loop death root): 700 open items · 20 dirty · budget 2 min · the tick
// process is KILLED mid-walk (real process exit, not a caught throw) → the next tick resumes from the checkpoint and all 20 are done
// within 2 ticks · liveness (heartbeat) never goes stale while items finish · a dirty set larger than the budget raises
// back-pressure. Fake clock · temp dirs · LLM 0 · git 0 · network 0.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backPressureLine, dirtyItems, parseTickBudgetPolicy, readTickProgress, runBudgetedTick, tickLiveness, writeTickProgress, type TickItem } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const POLICY_TEXT = 'defaults: { budget_sec: 120, heartbeat_stale_sec: 300, back_pressure_after_ticks: 2 }\nagents: { review-loop: { budget_sec: 120 } }\n';
const policy = parseTickBudgetPolicy(POLICY_TEXT, 'review-loop');
const T0 = Date.parse('2027-01-04T01:00:00Z');
const COST = 6_000; // one item = 6 s of fake clock → 20 items fit 120 s

function world(open = 700, dirty = 20) {
  const root = mkdtempSync(join(tmpdir(), 'loop-tick-budget-')); dirs.push(root);
  const file = join(root, 'tick-progress.json');
  const items: TickItem[] = Array.from({ length: open }, (_, i) => ({ key: `pr-${50000 + i}`, fingerprint: `h${i}`, rank: 2, since: new Date(T0 - (open - i) * 60_000).toISOString() }));
  // last tick finished everything; now `dirty` items moved (new head · new result) — two of them P0
  writeTickProgress(file, { v: 1, tickId: 't0', startedAt: new Date(T0).toISOString(), heartbeatAt: new Date(T0).toISOString(), done: Object.fromEntries(items.map(i => [i.key, i.fingerprint])), cursor: null, processed: 0, dirty: 0, deferred: 0, deferredTicks: 0 });
  const moved = items.map((i, n) => n % Math.floor(open / dirty) === 0 && n / Math.floor(open / dirty) < dirty ? { ...i, fingerprint: `${i.fingerprint}-new`, rank: n < 2 * Math.floor(open / dirty) ? 0 : 2 } : i);
  return { root, file, items: moved };
}

describe('loop tick budget — 700 open · 20 dirty · budget 2 min · kill mid-tick', () => {
  test('only the 20 dirty items are walked (P0 first) — never the 680 clean ones', () => {
    const w = world();
    const d = dirtyItems(w.items, readTickProgress(w.file));
    expect(d.length).toBe(20);
    expect(d.slice(0, 2).every(i => i.rank === 0)).toBe(true);
  });

  test('a killed tick keeps its done part · the next tick resumes · all 20 done within 2 ticks · liveness never stale', async () => {
    const w = world();
    const kit = join(import.meta.dir, 'index.ts');
    // tick 1 in its own process: 7 items finish, the process dies inside the 8th (kill -9 shape: no cleanup code runs)
    const script = join(w.root, 'tick1.ts');
    writeFileSync(script, `
      import { runBudgetedTick, parseTickBudgetPolicy } from ${JSON.stringify(kit)};
      const items = JSON.parse(process.argv[2]); let clock = ${T0}; let n = 0;
      await runBudgetedTick({ items, file: ${JSON.stringify(w.file)}, policy: parseTickBudgetPolicy(${JSON.stringify(POLICY_TEXT)}, 'review-loop'), tickId: 't1', now: () => clock,
        work: () => { n += 1; if (n === 8) process.exit(137); clock += ${COST}; } });
    `);
    const p1 = Bun.spawnSync(['bun', script, JSON.stringify(w.items)]);
    expect(p1.exitCode).toBe(137);
    const after1 = readTickProgress(w.file)!;
    expect(after1.cursor).not.toBeNull(); // died on an item
    expect(dirtyItems(w.items, after1).length).toBe(13); // 7 kept

    // tick 2: resumes, the 13 left (including the one it died on) fit the budget
    let clock = T0 + 10 * 60_000; const beats: number[] = [];
    const out = await runBudgetedTick({ items: w.items, file: w.file, policy, tickId: 't2', now: () => clock,
      work: () => { clock += COST; const p = readTickProgress(w.file)!; beats.push(tickLiveness(p, clock, policy).ageMs!); } });
    expect(out.processed.length).toBe(13);
    expect(out.deferred).toBe(0);
    expect(out.backPressure).toBe(false);
    expect(dirtyItems(w.items, readTickProgress(w.file)).length).toBe(0);
    expect(Math.max(...beats)).toBeLessThanOrEqual(COST); // the heartbeat is never older than one item
    expect(tickLiveness(readTickProgress(w.file), clock, policy).alive).toBe(true);
  });

  test('a dirty set larger than the budget carries over by priority and raises back-pressure after 2 ticks', async () => {
    const w = world(700, 50);
    let clock = T0;
    const t1 = await runBudgetedTick({ items: w.items, file: w.file, policy, tickId: 't1', now: () => clock, work: () => { clock += COST; } });
    expect([t1.processed.length, t1.deferred, t1.backPressure]).toEqual([20, 30, false]);
    const t2 = await runBudgetedTick({ items: w.items, file: w.file, policy, tickId: 't2', now: () => clock, work: () => { clock += COST; } });
    expect([t2.processed.length, t2.deferred, t2.backPressure]).toEqual([20, 10, true]);
    expect(backPressureLine('review-loop', t2)).toContain('dirty 30');
    const t3 = await runBudgetedTick({ items: w.items, file: w.file, policy, tickId: 't3', now: () => clock, work: () => { clock += COST; } });
    expect([t3.processed.length, t3.deferred, t3.backPressure]).toEqual([10, 0, false]);
  });

  test('a failing item is not marked done (walked again next tick) and the walk goes on', async () => {
    const w = world(700, 20);
    let clock = T0; const failed: string[] = [];
    const bad = dirtyItems(w.items, readTickProgress(w.file))[3]!.key;
    const t1 = await runBudgetedTick({ items: w.items, file: w.file, policy, tickId: 't1', now: () => clock,
      work: i => { clock += COST; if (i.key === bad) throw new Error('synthetic git failure'); }, onError: i => failed.push(i.key) });
    expect(failed).toEqual([bad]);
    expect(t1.processed.length).toBe(19);
    expect(dirtyItems(w.items, readTickProgress(w.file)).map(i => i.key)).toEqual([bad]);
  });

  test('a stuck tick is visible: no item finished for heartbeat_stale_sec → not alive', () => {
    const p = { heartbeatAt: new Date(T0).toISOString(), cursor: 'pr-50007' };
    expect(tickLiveness(p, T0 + 301_000, policy).alive).toBe(false);
    expect(tickLiveness(p, T0 + 301_000, policy).line).toContain('pr-50007');
  });

  test('the live policy file parses (defaults ⊕ review-loop override)', () => {
    const { loadTickBudgetPolicy } = require('./index.js') as typeof import('./index.js');
    expect(loadTickBudgetPolicy('review-loop').budgetMs).toBe(120_000);
  });

  // REVIEW-START-MIN-LEDGER: the start value moves by one ledger row, stays inside the action ceiling, and touches no other loop.
  test('a ledger row moves the review starts per tick, and an out-of-range row is refused', async () => {
    const { loadTickBudgetPolicy } = require('./index.js') as typeof import('./index.js');
    const { setOpsValue, resetOpsValuesMemo } = require('../ops-values/live.js') as typeof import('../ops-values/live.js');
    const root = mkdtempSync(join(tmpdir(), 'loop-tick-ledger-')); dirs.push(root);
    const prev = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo();
    try {
      const set = (key: string, value: string) => setOpsValue({ key: `loop-tick-budget.yaml#agents.review-loop.${key}`, value, by: 'OP', why: 'scene' }, { stateRoot: root });
      expect(loadTickBudgetPolicy('review-loop').startMinPerTick).toBe(2);
      expect((await set('start_min_per_tick', '17')).ok).toBe(false);
      expect(loadTickBudgetPolicy('review-loop').startMinPerTick).toBe(2);
      expect(await set('start_min_per_tick', '12')).toMatchObject({ ok: true });
      expect((await set('budget_sec', '180')).ok).toBe(true);
      expect(loadTickBudgetPolicy('review-loop')).toMatchObject({ startMinPerTick: 12, budgetMs: 180_000 });
      expect(loadTickBudgetPolicy('land-graph').budgetMs).toBe(120_000);
    } finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; resetOpsValuesMemo(); }
  });
});
