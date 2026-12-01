// Memory sim world — lifecycle devices and scenarios M13–M18 (SIM-WORLD-MEMORY · S0b).
// Three devices on top of D17's logical clock (store.ts createLogicalClock, D7 family) — none duplicates a ledger device:
//   D17-CLOCK  decay clock: the REAL surface-events store (openSurfaceEventsDb(':memory:')) + applyMemoryDecay/recallEvents
//              driven by an injected nowMs. It is not a fake formula: it moves the clock, product code answers.
//   D17-MYELIN usage statistics: counts recalls through the real recallEvents (recall_count) and asks the product for an
//              m0–m4 grade; today the product has no grade, no hit count and no failure path (MEMORY-SIGNALS §5-2).
//   D17-WRITER writer death + resume over SimMemoryStore (armDeathMidWrite) with a batch writer that replays on resume.
// Scenarios (literal ids): M13 «오늘 안 식음» · M14 usage → m-grade · M15 failure → demyelination · M16 writer death → 0
// partial rows · M17 resume → 0 duplicates · M18 clock × stats (a recalled memory outlives the unrecalled one).
// Expected values are literals in the scenario bodies and in sim-world-expect.json, never derived from product constants (rule 11).
import * as surfaceEvents from '../../../domains/surface-events.js';
import { createLogicalClock, MemoryStoreError, SimMemoryStore, type MemoryClock } from './store.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const DAY = 86_400_000;
const START = '2026-11-19T00:00:00.000Z';
const NO_GRADE = 'surface-events: m0~m4 등급 API·적중 계수 없음 — recall_count 만 있다';

type Clock = MemoryClock & { advance(ms: number): void };

export interface DecayClockDevice {
  readonly clock: Clock;
  /** Record an episode stamped with the injected clock; returns its id. */
  record(text: string, importance: number): string;
  /** Run the product's batch decay at the injected now. */
  decay(): { hot: number; warm: number; cold: number; changed: number };
  tier(id: string): string | null;
  recall(query: string): string[];
  recallCount(id: string): number;
  columns(): string[];
  close(): void;
}
function createDecayClock(): DecayClockDevice {
  const clock = createLogicalClock(START);
  const db = surfaceEvents.openSurfaceEventsDb(':memory:');
  const one = <T>(sql: string, ...args: string[]) => db.prepare(sql).get(...args) as T | null;
  return {
    clock,
    record: (text, importance) => surfaceEvents.recordEvent(db, { surface: 'cli', direction: 'outbound', kind: 'alert', text, importance,
      ts: new Date(clock.now()).toISOString() }),
    decay: () => surfaceEvents.applyMemoryDecay(db, { nowMs: clock.now() }),
    tier: id => one<{ tier: string | null }>('SELECT tier FROM events WHERE id = ?', id)?.tier ?? null,
    recall: query => surfaceEvents.recallEvents(db, { query, limit: 1, nowMs: clock.now() }).map(row => row.id),
    recallCount: id => one<{ recall_count: number }>('SELECT recall_count FROM events WHERE id = ?', id)?.recall_count ?? -1,
    columns: () => (db.prepare('PRAGMA table_info(events)').all() as { name: string }[]).map(column => column.name),
    close: () => db.close(),
  };
}

export interface MyelinUsageDevice {
  readonly clock: DecayClockDevice;
  record(text: string): string;
  /** One successful use of the memory: a recall that returned it. */
  recallHit(id: string, query: string): void;
  /** The product's grade for this memory, or null when the product has no such API. */
  grade(id: string): string | null;
  /** The product's failure-report entry point, or null when none exists. */
  reportFailure(id: string): boolean;
}
function createMyelinUsage(): MyelinUsageDevice {
  const clock = createDecayClock();
  const api = surfaceEvents as unknown as Record<string, unknown>;
  return {
    clock,
    record: text => clock.record(text, 5),
    recallHit(id, query) {
      if (!clock.recall(query).includes(id)) throw new Error(`recall of "${query}" did not return ${id}`);
    },
    grade: id => (typeof api['myelinGrade'] === 'function' ? String((api['myelinGrade'] as (db: unknown, id: string) => unknown)(null, id)) : null),
    reportFailure: () => typeof api['recordMyelinFailure'] === 'function',
  };
}

export interface WriterDevice {
  readonly clock: Clock;
  readonly store: SimMemoryStore;
  /** Write every line in order as one run; `dieOn` (1-based) arms a mid-write death on that line. Returns what happened. */
  batch(runId: string, lines: readonly string[], dieOn?: number): Promise<{ written: number; died: boolean }>;
}
const WHERE = Object.fromEntries([['graph', 'g-w'], ['node', 'n-w']].map(([kind, id]) => [`${kind}Id`, id])) as { graphId: string; nodeId: string };
function createWriter(): WriterDevice {
  const clock = createLogicalClock(START);
  const store = new SimMemoryStore(clock);
  return { clock, store, async batch(runId, lines, dieOn) {
    let written = 0;
    for (const [index, text] of lines.entries()) {
      if (dieOn === index + 1) store.armDeathMidWrite();
      try { await store.write({ tenant: 't-x', ...WHERE, runId, key: `line-${index + 1}`, text }); written++; }
      catch (error) { if (error instanceof MemoryStoreError && error.code === 'writer-died') return { written, died: true }; throw error; }
    }
    return { written, died: false };
  } };
}

export const simWorldDevices: readonly SimWorldDeviceDef<unknown>[] = [
  { id: 'D17-CLOCK', title: 'decay clock over the real surface-events store', create: createDecayClock, dispose: device => (device as DecayClockDevice).close() },
  { id: 'D17-MYELIN', title: 'myelin usage statistics over the real recall counter', create: createMyelinUsage,
    dispose: device => (device as MyelinUsageDevice).clock.close() },
  { id: 'D17-WRITER', title: 'writer death and resume over D17', create: createWriter },
];

const fail = (diff: string, reason: string): SimWorldScenarioOutcome => ({ ok: false, diff, reason });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'M13', title: '오늘 안 식음 — 중요도 5 미회상 기억은 22일 전 hot, 23일째 warm', devices: ['D17-CLOCK'], async run(ctx) {
    const device = ctx.device<DecayClockDevice>('D17-CLOCK');
    const id = device.record('m13 note', 5);
    const observed: Record<string, string | null> = {};
    for (const [label, days] of [['day0', 0], ['day21', 21], ['day23', 2]] as const) {
      device.clock.advance(days * DAY);
      device.decay();
      observed[label] = device.tier(id);
    }
    const expected = { day0: 'hot', day21: 'hot', day23: 'warm' };
    return same(observed, expected) ? { ok: true } : fail(`tier by day: expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}`, 'tier boundary moved');
  } },
  { id: 'M14', title: '회상 적중 3회 → m2 등급', devices: ['D17-MYELIN'], async run(ctx) {
    const device = ctx.device<MyelinUsageDevice>('D17-MYELIN');
    const id = device.record('alpha routine fix');
    for (let i = 0; i < 3; i++) device.recallHit(id, 'alpha');
    const count = device.clock.recallCount(id);
    if (count !== 3) return fail(`recall_count after 3 hits: expected 3, got ${count}`, 'recall counter drifted');
    const grade = device.grade(id);
    return grade === 'm2' ? { ok: true } : fail(`grade after 3 recalled hits (recall_count 3): expected m2, got ${grade ?? 'no grade API'}`, NO_GRADE);
  } },
  { id: 'M15', title: 'm2 경로 실패 1회 → 탈수초(한 단계 강등)', devices: ['D17-MYELIN'], async run(ctx) {
    const device = ctx.device<MyelinUsageDevice>('D17-MYELIN');
    const id = device.record('alpha routine fix');
    for (let i = 0; i < 3; i++) device.recallHit(id, 'alpha');
    if (!device.reportFailure(id)) return fail('failure report: expected an entry point, got none (recall_count 3 stays; no demotion path)', NO_GRADE);
    const grade = device.grade(id);
    return grade === 'm1' ? { ok: true } : fail(`grade after one failure from m2: expected m1, got ${grade ?? 'no grade API'}`, NO_GRADE);
  } },
  { id: 'M16', title: '쓰기 중 writer 사망 → 부분 쓰기 0', devices: ['D17-WRITER'], async run(ctx) {
    const device = ctx.device<WriterDevice>('D17-WRITER');
    const result = await device.batch('r-16', ['only line'], 1);
    const events = device.store.events().map(event => event.type);
    const observed = { died: result.died, rows: device.store.all().length, events };
    const expected = { died: true, rows: 0, events: ['memory.writer-died'] };
    return same(observed, expected) ? { ok: true } : fail(`after death mid-write: expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}`, 'partial write left');
  } },
  { id: 'M17', title: '사망 후 재개 → 중복 0 · 3줄 정확히', devices: ['D17-WRITER'], async run(ctx) {
    const device = ctx.device<WriterDevice>('D17-WRITER');
    const lines = ['line a', 'line b', 'line c'];
    const first = await device.batch('r-17', lines, 2);
    const afterDeath = device.store.all().map(row => row.text);
    const resumed = await device.batch('r-17', lines);
    const observed = { first, afterDeath, resumed, texts: device.store.all().map(row => row.text), ids: device.store.all().map(row => row.id),
      deduped: device.store.events().filter(event => event.type === 'memory.write-deduped').length };
    const expected = { first: { written: 1, died: true }, afterDeath: ['line a'], resumed: { written: 3, died: false },
      texts: ['line a', 'line b', 'line c'], ids: ['mem-1', 'mem-2', 'mem-3'], deduped: 1 };
    return same(observed, expected) ? { ok: true } : fail(`resume: expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}`, 'duplicate or lost row');
  } },
  { id: 'M18', title: '시계 × 통계 — 10회 회상된 기억은 23일째에도 hot, 미회상은 warm', devices: ['D17-CLOCK'], async run(ctx) {
    const device = ctx.device<DecayClockDevice>('D17-CLOCK');
    const recalled = device.record('alpha memory', 5);
    const plain = device.record('beta memory', 5);
    device.clock.advance(DAY);
    for (let i = 0; i < 10; i++) device.recall('alpha');
    const count = device.recallCount(recalled);
    device.clock.advance(22 * DAY);
    device.decay();
    const observed = { count, recalled: device.tier(recalled), plain: device.tier(plain) };
    const expected = { count: 10, recalled: 'hot', plain: 'warm' };
    return same(observed, expected) ? { ok: true } : fail(`tier at day 23: expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}`, 'recall did not extend stability');
  } },
];
