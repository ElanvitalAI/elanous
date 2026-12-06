// LAND-TRAIN-BUNDLE v1.1 — queue intake: `eln land train serve` reads the lane queue file (one `PR|note` line per car, head =
// next) and keeps up to `intake.workers` trains in flight, each over cars whose files are disjoint from every train in flight
// (optimistic concurrency: each train is checked on the main it saw; lands stay one writer under the land flock and
// op-direct-land-v2 re-checks the receipt main is an ancestor of the current main). Cars leave the queue only when a train takes
// them; sent-back cars (unmeasured · main red · land held · conflict) go back to the queue head; culprits and refusals leave it
// with a ledger line. The queue file is shared with other writers under the same flock (`<queue>.lk` or LAND_TRAIN_QUEUE_LOCK).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Car, LandTrainPolicy } from './plan.js';
import { composeTrain } from './plan.js';
import { stackParentOf } from './stacks.js';
import type { TrainRunResult } from './body.js';

export interface QueueLine { pr: number; note: string }

/** `PR|note` lines (a bare `PR` is fine); anything else is kept but never taken. */
export function parseQueue(text: string): QueueLine[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => { const [n, ...rest] = l.split('|'); return { pr: Number(n), note: rest.join('|') }; })
    .filter((q) => Number.isSafeInteger(q.pr) && q.pr > 0)
    // A PR listed twice rides once (its first line wins); a take removes every line of it.
    .filter((q, i, all) => all.findIndex((x) => x.pr === q.pr) === i);
}

/** The queue file and its flock — the IO edge (sims use a fake). */
export interface QueueStore {
  read(): QueueLine[];
  /** Remove these PRs' lines (atomic under the queue lock). */
  take(prs: readonly number[]): void;
  /** Put lines back at the queue head (atomic under the queue lock). */
  requeue(lines: readonly QueueLine[]): void;
}

export function fileQueueStore(file: string, lock = `${file}.lk`): QueueStore {
  const locked = (script: string, args: string[], input = ''): void => {
    const r = spawnSync('flock', [lock, 'sh', '-c', script, 'land-train-queue', file, ...args], { input, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`queue ${file}: ${(r.stderr ?? '').trim() || `rc=${r.status}`}`);
  };
  return {
    read: () => { try { return parseQueue(readFileSync(file, 'utf8')); } catch { return []; } },
    take(prs) {
      if (!prs.length) return;
      locked('grep -vE "^($2)(\\||$)" "$1" > "$1.take" || true; mv "$1.take" "$1"', [prs.join('|')]);
    },
    requeue(lines) {
      if (!lines.length) return;
      locked('cat - "$1" > "$1.requeue" && mv "$1.requeue" "$1"', [], lines.map((l) => `${l.pr}|${l.note.replace(/\n/g, ' ')}`).join('\n') + '\n');
    },
  };
}

export interface ServeDeps {
  queue: QueueStore;
  resolve(prs: readonly number[]): Promise<{ cars: Car[]; skipped: { pr: number; why: string; /** GitHub / git unreadable now — stays queued */ transient?: boolean;
    /** TRAIN-INTAKE-REVIEW-PARK: a review hold of this head (review FAIL · hold mark) — stays queued, parked until the admission lifts */
    hold?: { head: string } }[] }>;
  runTrain(cars: readonly Car[]): Promise<TrainRunResult>;
  ledger(event: Record<string, unknown>): void;
  wait(ms: number): Promise<void>;
  /** clock for park backoffs (sims) · live = Date.now */
  now?(): number;
  /** Stack release (code node): children whose base landed go to repair, then into the queue on a GREEN receipt. */
  stacks?(): void;
  /** Needs-merge repair (the smart-merge graph): bring a parked car onto main. The new head returns through unpark (it needs a
   *  GREEN receipt — the smart-merge receipt over the old head's GREEN counts, see resolveCars). Absent = parked cars only wait. */
  repair?(car: { pr: number; head: string }): Promise<{ outcome: string; head?: string; detail?: string }>;
  /** LAND-TRAIN-BATCH-RESTORE: a stacked child rides without its parent only once the parent landed on main (true) · null/false/absent = not shown. */
  landed?(pr: number): boolean | null;
  /** TRAIN-REVIEW-READBACK-EARLY: a settled review exists on this head now (REVIEW-LOOP settled it · or a clearing PASS/WARN) — a
   *  review-held car is due at once instead of at the end of its hold backoff. null/false/absent = wait for the backoff. */
  reviewSettled?(pr: number, head: string): boolean | null;
  /** Stop once nothing is in flight and this says so (tests · sims); live = never. */
  stop?(): boolean;
}

/**
 * One pick: read the queue head window, resolve the cars not in flight, compose a train whose files are disjoint from every train
 * in flight, take exactly those lines from the queue. Skipped PRs (closed · draft · no same-head GREEN receipt · conflict markers)
 * leave the queue with a ledger line — the lane re-appends them after a new pregate.
 */
export async function pickTrain(deps: ServeDeps, policy: LandTrainPolicy, busyFiles: ReadonlySet<string>, busyPrs: ReadonlySet<number>,
  onHold?: (s: { pr: number; why: string; head: string }) => void): Promise<Car[]> {
  const window = deps.queue.read().filter((q) => !busyPrs.has(q.pr)).slice(0, policy.intake.window);
  if (!window.length) return [];
  const resolved = await deps.resolve(window.map((q) => q.pr));
  const parentOf = new Map(window.map((q) => [q.pr, stackParentOf(q.note)]));
  const cars = resolved.cars.map((c) => { const p = parentOf.get(c.pr); return p ? { ...c, stackParent: p } : c; });
  const skipped = resolved.skipped;
  // A definitive skip (closed · draft · base · no receipt · conflict markers) leaves the queue; a transient one (GitHub or git
  // unreadable right now) stays queued for the next pick.
  // TRAIN-INTAKE-REVIEW-PARK (12-06 P0): a review hold (a review FAIL · an explicit hold mark) can lift WITHOUT a new head — a
  // CROWN/OP or delegated waiver row, a reader fix, a policy change. It stays in the queue file (survives a train restart) and is
  // parked in memory (out of the window, re-read every hold backoff by unpark) — never dropped like closed · draft · no receipt.
  const holds = onHold ? skipped.filter((s) => !s.transient && s.hold) : [];
  for (const s of holds) onHold!({ pr: s.pr, why: s.why, head: s.hold!.head });
  const gone = skipped.filter((s) => !s.transient && !(onHold && s.hold));
  if (gone.length) deps.queue.take(gone.map((s) => s.pr));
  if (skipped.length) deps.ledger({ event: 'train.intake-skip', skipped });
  // a stacked child carries its parent's changes: it rides with its parent (same train · composeTrain keeps the order) or after the
  // parent landed — never while the parent is in another train in flight or parked, never ahead of it
  const boardable = cars.filter((c) => c.files !== null && !c.files.some((f) => busyFiles.has(f)));
  // a parent counts only if it can board this pick itself (in the window AND boardable) — else only a landed parent lets the child go;
  // walked to a fixpoint so a chain whose root cannot board holds all of it
  let free = boardable;
  for (let changed = true; changed;) {
    const here = new Set(free.map((c) => c.pr));
    const next = free.filter((c) => c.stackParent === undefined || (!busyPrs.has(c.stackParent) && (here.has(c.stackParent) || deps.landed?.(c.stackParent) === true)));
    changed = next.length !== free.length; free = next;
  }
  const { train } = composeTrain(free, policy);
  if (train.length) deps.queue.take(train.map((c) => c.pr));
  return train;
}

/** Keep up to intake.workers trains in flight until stop() (live: forever). */
export async function serveQueue(deps: ServeDeps, policy: LandTrainPolicy): Promise<{ trains: number; landed: number[]; culprits: number[]; requeued: number[]; parked: number[]; cards: number[] }> {
  const busyFiles = new Set<string>(); const busyPrs = new Set<number>();
  const inFlight = new Set<Promise<void>>();
  // Parked cars (conflict with main): out of the queue until resolve shows a new head with a GREEN receipt.
  const parked = new Map<number, { head: string; why: string; until?: number; transport?: boolean; /** still a line in the queue file (an intake review hold) */ queued?: boolean }>();
  const transportHolds = new Map<number, number>();
  const earlyReadback = new Set<string>();
  const now = deps.now ?? (() => Date.now());
  // Smart-merge runs in flight (not trains: they hold no worker) · the head each PR was last sent with (one try per head).
  const repairing = new Set<number>(); const repairedHead = new Map<number, string>();
  const kickRepairs = (): void => {
    if (!deps.repair) return;
    for (const [pr, p] of parked) {
      if (repairing.size >= policy.intake.repairWorkers) return;
      if (p.until !== undefined || p.transport || repairing.has(pr) || repairedHead.get(pr) === p.head) continue;
      repairing.add(pr); repairedHead.set(pr, p.head);
      deps.ledger({ event: 'train.repair', pr, head: p.head, why: p.why });
      deps.repair({ pr, head: p.head })
        .then((r) => deps.ledger({ event: 'train.repaired', pr, outcome: r.outcome, ...(r.head ? { head: r.head } : {}), ...(r.detail ? { detail: r.detail.slice(0, 300) } : {}) }),
          (e: unknown) => deps.ledger({ event: 'train.repair-error', pr, error: String(e).slice(0, 300) }))
        .finally(() => repairing.delete(pr));
    }
  };
  const unpark = async (): Promise<void> => {
    if (!parked.size) return;
    const prs = [...parked.keys()].filter((n) => !busyPrs.has(n));
    if (!prs.length) return;
    const { cars, skipped } = await deps.resolve(prs);
    for (const car of cars) {
      const p = parked.get(car.pr)!;
      // TRAIN-REVIEW-READBACK-EARLY (12-07 00:3x P0 · lands 3/h): a held car waited the full hold backoff (600 s) after its review
      // had already settled — every security-4 car paid one extra backoff. A backoff hold on the same head whose review settled is due now.
      let settled = false;
      // once per head: a car held again after its settled review waits the normal backoff (no hot re-board loop)
      if (p.until !== undefined && car.head === p.head && now() < p.until && deps.reviewSettled && !earlyReadback.has(`${car.pr}@${car.head}`)) {
        try { settled = deps.reviewSettled(car.pr, car.head) === true; } catch { settled = false; }
        if (settled) earlyReadback.add(`${car.pr}@${car.head}`);
      }
      const due = p.until !== undefined && (now() >= p.until || settled);
      if (car.head === p.head && !due) continue; // same head, backoff not over (or none: still the conflicting one)
      parked.delete(car.pr);
      if (car.head !== p.head) transportHolds.delete(car.pr);
      // an intake review hold never left the queue file: unparking is just letting the window see it again
      const sameWhy = settled ? 'review settled' : 'backoff';
      if (p.queued) { deps.ledger({ event: 'train.unpark', pr: car.pr, head: car.head, why: car.head !== p.head ? 'new head' : settled ? 'review settled' : 'review hold lifted' }); continue; }
      deps.queue.requeue([{ pr: car.pr, note: (car.head !== p.head ? `unparked: new head ${car.head.slice(0, 12)} with a GREEN receipt (was: ${p.why})` : `unparked: ${sameWhy === 'backoff' ? 'backoff over' : 'review settled'} (was: ${p.why})`).slice(0, 200) }]);
      deps.ledger({ event: 'train.unpark', pr: car.pr, head: car.head, why: car.head !== p.head ? 'new head' : sameWhy });
    }
    // closed · merged · base changed → nothing to wait for (a missing receipt on a new head keeps it parked)
    for (const s of skipped) if (!s.transient && /^state |^base /.test(s.why)) {
      parked.delete(s.pr);
      for (const k of earlyReadback) if (k.startsWith(`${s.pr}@`)) earlyReadback.delete(k); // the serve process is long-lived
      deps.ledger({ event: 'train.unpark-drop', pr: s.pr, why: s.why });
    }
  };
  const sum = { trains: 0, landed: [] as number[], culprits: [] as number[], requeued: [] as number[], parked: [] as number[], cards: [] as number[] };
  const launch = (train: Car[]): void => {
    const files = train.flatMap((c) => c.files ?? []);
    for (const f of files) busyFiles.add(f);
    for (const c of train) busyPrs.add(c.pr);
    sum.trains++;
    const p = deps.runTrain(train).then((res) => {
      // A run that did not finish (a handler threw mid-train) leaves cars with no outcome: they go back too.
      const decided = new Set([...res.landed.map((l) => l.pr), ...res.culprits.map((c) => c.pr), ...res.refused.map((r) => r.pr), ...res.sentBack.map((s) => s.pr)]);
      if (res.status !== 'done') for (const c of train) if (!decided.has(c.pr)) res.sentBack.push({ pr: c.pr, why: `land train run ${res.status} before this car had an outcome` });
      const uniq = res.sentBack.filter((s, i, a) => a.findIndex((x) => x.pr === s.pr) === i);
      for (const s of uniq) {
        if (!s.park) continue;
        const until = s.park.backoff ? now() + policy.intake.holdBackoffSec * 1000 : undefined;
        parked.set(s.pr, { head: s.park.head, why: s.why.slice(0, 120), ...(until !== undefined ? { until } : {}), ...(s.park.transport ? { transport: true } : {}) });
        sum.parked.push(s.pr);
        deps.ledger({ event: 'train.parked', pr: s.pr, head: s.park.head, why: (s.park.backoff ? 'hold: ' : 'needs-merge: ') + s.why.slice(0, 160), ...(until !== undefined ? { until: new Date(until).toISOString() } : {}) });
        if (s.park.transport) {
          const n = (transportHolds.get(s.pr) ?? 0) + 1; transportHolds.set(s.pr, n);
          // the card once, when the transport holds reach the policy count
          if (n === policy.intake.cardAfterHolds) { sum.cards.push(s.pr); deps.ledger({ event: 'train.human', pr: s.pr, why: `${n} transport holds in a row: ${s.why.slice(0, 160)}` }); }
        } else transportHolds.delete(s.pr);
      }
      const back = uniq.filter((s) => !s.park).map((s) => ({ pr: s.pr, note: `requeued by land train: ${s.why}`.slice(0, 200) }));
      deps.queue.requeue(back);
      sum.landed.push(...res.landed.map((l) => l.pr)); sum.culprits.push(...res.culprits.map((c) => c.pr)); sum.requeued.push(...back.map((b) => b.pr));
      deps.ledger({ event: 'train.serve-done', cars: train.map((c) => c.pr), landed: res.landed.map((l) => l.pr), culprits: res.culprits.map((c) => c.pr), refused: res.refused.map((r) => r.pr), requeued: back.map((b) => b.pr) });
    }, (e: unknown) => {
      // The run itself crashed (not a verdict): every car goes back to the queue head.
      deps.queue.requeue(train.map((c) => ({ pr: c.pr, note: `requeued: land train run crashed (${e instanceof Error ? e.message : String(e)})`.slice(0, 200) })));
      sum.requeued.push(...train.map((c) => c.pr));
      deps.ledger({ event: 'train.serve-crash', cars: train.map((c) => c.pr), error: String(e).slice(0, 300) });
    }).finally(() => {
      for (const f of files) busyFiles.delete(f);
      for (const c of train) busyPrs.delete(c.pr);
      inFlight.delete(p);
    });
    inFlight.add(p);
  };
  for (;;) {
    let picked = false;
    try { deps.stacks?.(); } catch (e) { deps.ledger({ event: 'train.stack-error', error: String(e).slice(0, 300) }); }
    try { await unpark(); } catch (e) { deps.ledger({ event: 'train.unpark-error', error: String(e).slice(0, 300) }); }
    try { kickRepairs(); } catch (e) { deps.ledger({ event: 'train.repair-error', error: String(e).slice(0, 300) }); }
    while (inFlight.size < policy.intake.workers) {
      // Let the event loop breathe before each pick (12-04 14:2x live: resolve is synchronous git and a conflict-only train
      // settles in microtasks, so back-to-back picks never yielded — finished shard children sat unreaped 6+ min, checks stalled).
      await new Promise<void>((r) => setImmediate(r));
      const train = await pickTrain(deps, policy, busyFiles, new Set([...busyPrs, ...parked.keys()]), (h) => {
        if (parked.has(h.pr)) return;
        const until = now() + policy.intake.holdBackoffSec * 1000;
        parked.set(h.pr, { head: h.head, why: h.why.slice(0, 120), until, queued: true });
        sum.parked.push(h.pr);
        deps.ledger({ event: 'train.parked', pr: h.pr, head: h.head, why: `review hold (queued): ${h.why.slice(0, 160)}`, until: new Date(until).toISOString() });
      });
      if (!train.length) break;
      launch(train); picked = true;
    }
    // stop() is asked only when nothing is in flight (a finishing train may requeue cars).
    if (!inFlight.size && deps.stop?.()) return sum;
    if (inFlight.size && (picked || inFlight.size >= policy.intake.workers)) await Promise.race([...inFlight]);
    else if (inFlight.size) await Promise.race([...inFlight, deps.wait(policy.intake.idleSec * 1000)]);
    else await deps.wait(policy.intake.idleSec * 1000);
  }
}
