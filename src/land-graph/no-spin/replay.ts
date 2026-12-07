/**
 * LAND-NO-SPIN sim proof — replay recorded land-train serve events (`LAND_TRAIN {json}` lines) and land ledger rows through the
 * new decide logic (loop breaker · stack unstack · shard verdict carry) and count the cycles it would not have spent. A carry is
 * checked against what the recorded re-run actually returned: a carried green whose recorded re-run was red = a false carry.
 * Conservative: shard carry here needs the exact same PR set ⊕ heads (identity across heads is not replayed) → a lower bound.
 */
import { createLoopBreaker } from './loop-breaker.js';
import type { CarryKind, NoSpinPolicy } from './policy.js';
import { createShardCarry } from './verdict-carry.js';
import { loopCause } from '../train/queue.js';

export type Ev = Record<string, unknown> & { at: string; event: string };

export interface ReplayReport {
  stack: { failedRows: number; wouldRun: number; saved: number; pairs: number };
  unmeasured: { checks: number; wouldRun: number; saved: number; cars: number; cards: number };
  shards: { runs: number; carried: number; carriedSameMain: number; carriedBaseUntouched: number; falseCarries: number; falseDetail: string[] };
  intakeSkip: { rows: number; wouldRun: number; saved: number };
}

export function parseServeLog(text: string): Ev[] {
  return text.split('\n').flatMap((l) => {
    const i = l.indexOf('{');
    if (i < 0 || !l.startsWith('LAND_TRAIN')) return [];
    try { const j = JSON.parse(l.slice(i)) as Ev; return typeof j.at === 'string' && typeof j.event === 'string' ? [j] : []; } catch { return []; }
  });
}

export function replayServe(events: readonly Ev[], policy: NoSpinPolicy, o: {
  baseChanged?: (a: string, b: string) => string[] | null; childMergedAt?: (child: number) => number | null;
  /** the PR's head at time t (e.g. from the land ledger) — when the serve log names none */
  headAt?: (pr: number, t: number) => string | null;
  /** the PR head's own files · null = unknown (then only a same-main carry is replayed — never a base-untouched one) */
  filesOf?: (pr: number, head: string) => string[] | null;
} = {}): ReplayReport {
  const ms = (e: Ev) => Date.parse(e.at);
  // ── stack: per pair, the breaker ⊕ unstack_after_failures (and a child merged before the row = dropped at once) ──
  const stackB = createLoopBreaker(() => policy.loop);
  const unstacked = new Set<string>();
  const stack = { failedRows: 0, wouldRun: 0, saved: 0, pairs: 0 };
  const pairs = new Set<string>();
  // ── unmeasured send-back: per car set ──
  const carB = createLoopBreaker(() => policy.loop);
  const unmeasured = { checks: 0, wouldRun: 0, saved: 0, cars: 0, cards: 0 };
  const unmCars = new Set<string>();
  // ── intake skips (transient) ──
  const skipB = createLoopBreaker(() => policy.loop);
  const intakeSkip = { rows: 0, wouldRun: 0, saved: 0 };
  // ── shards ──
  const builds = new Map<string, { cars: number[]; main: string }>();
  const heads = new Map<number, string>();
  const shards = { runs: 0, carried: 0, carriedSameMain: 0, carriedBaseUntouched: 0, falseCarries: 0, falseDetail: [] as string[] };
  const carry = createShardCarry({ policy: () => policy.carry, sameIdentity: (_pr, a, b) => a === b, baseChanged: o.baseChanged ?? (() => null) });
  for (const e of events) {
    const t = ms(e);
    if (typeof e.pr === 'number' && typeof e.head === 'string') heads.set(e.pr, e.head);
    if (e.event === 'train.stack-retarget-failed') {
      const k = `${String(e.base)}:${String(e.child)}`; pairs.add(k); stack.failedRows++;
      const merged = o.childMergedAt?.(Number(e.child)) ?? null;
      if (unstacked.has(k) || (merged !== null && merged <= t)) { if (merged !== null && merged <= t) unstacked.add(k); continue; }
      if (stackB.blockedUntil(k, t)) continue;
      stack.wouldRun++;
      const s = stackB.strike(k, 'retarget-failed', t);
      if (s.count >= policy.stack.unstackAfterFailures) unstacked.add(k);
    } else if (e.event === 'train.build' && typeof e.commit === 'string' && Array.isArray(e.cars)) {
      builds.set(e.commit, { cars: e.cars as number[], main: String(e.main) });
    } else if (e.event === 'train.check' && Array.isArray(e.cars) && (e.cars as unknown[]).length) {
      // per PR, like serveQueue's breaker (`car:<pr>`): a train runs only when none of its cars is in backoff
      const ks = (e.cars as number[]).map((pr) => `car:${pr}`);
      if (e.verdict === 'unmeasured') {
        unmeasured.checks++; for (const k of ks) unmCars.add(k);
        if (ks.some((k) => carB.blockedUntil(k, t))) continue;
        unmeasured.wouldRun++;
        for (const k of ks) if (carB.strike(k, loopCause('combined check unmeasured'), t).cardNow) unmeasured.cards++;
      } else for (const k of ks) carB.clear(k);
    } else if (e.event === 'train.intake-skip' && Array.isArray(e.skipped)) {
      for (const s of e.skipped as Array<{ pr: number; why: string; transient?: boolean }>) {
        if (!s.transient) continue;
        intakeSkip.rows++;
        const k = `car:${s.pr}`;
        if (skipB.blockedUntil(k, t)) continue;
        intakeSkip.wouldRun++;
        skipB.strike(k, loopCause(`intake-skip: ${s.why}`), t);
      }
    } else if (e.event === 'train.shard' && typeof e.commit === 'string' && typeof e.shard === 'string' && e.verdict !== 'preempted') {
      const b = builds.get(e.commit);
      if (!b || !b.cars.length) continue;
      const kind = e.shard as CarryKind;
      const cars = b.cars.map((pr) => {
        const head = o.headAt?.(pr, t) ?? heads.get(pr) ?? `unknown-${pr}`;
        return { pr, head, files: head.startsWith('unknown-') ? null : (o.filesOf?.(pr, head) ?? null) };
      });
      if (cars.some((c) => c.head.startsWith('unknown-'))) { shards.runs++; continue; }
      // unknown own files: replay only a same-main carry (a base-untouched carry needs the files it depends on)
      const known = cars.every((c) => c.files !== null);
      const asCars = cars.map((c) => ({ ...c, files: c.files ?? [] }));
      const hit0 = carry.lookup(kind, b.main, asCars, t);
      const hit = hit0 && (known || hit0.via === 'same-main') ? hit0 : null;
      if (hit) {
        shards.carried++;
        if (hit.via === 'same-main') shards.carriedSameMain++; else shards.carriedBaseUntouched++;
        if (e.verdict === 'red') { shards.falseCarries++; shards.falseDetail.push(`${kind} ${b.cars.join(',')} main ${b.main.slice(0, 10)} → recorded red`); }
        continue;
      }
      shards.runs++;
      carry.record(kind, b.main, e.commit, asCars, { verdict: String(e.verdict), detail: String(e.detail ?? '') }, t);
    }
  }
  stack.pairs = pairs.size; stack.saved = stack.failedRows - stack.wouldRun;
  unmeasured.cars = unmCars.size; unmeasured.saved = unmeasured.checks - unmeasured.wouldRun;
  intakeSkip.saved = intakeSkip.rows - intakeSkip.wouldRun;
  return { stack, unmeasured, shards, intakeSkip };
}
