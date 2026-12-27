// OP-EMERGENCY-ENQUEUE-GRAPH (대표 12-17 «land-enqueue.sh 같은 것은 그래프 러너로 변경») — the OP's emergency door onto the land train
// queue, as the steps of graphs/land/op-emergency-enqueue.yaml (kit:land-enqueue).
//
// S: seat-state/OP/tools/land-enqueue.sh judged the review with its own (11-xx) rules and wrote the retired OP land-queue.tsv — on 12-17
//    02:5x all 6 OP registrations were REFUSEd («review-missing» / FAIL) for PRs the train's review door admits (review not required ·
//    delegated waiver), while the train queue (hq-lane.queue) never saw them.
// C: a second judge in a script drifts from the train's every time the train's rules move (Occam: one judge).
// Q: how does the OP put one PR on the train with exactly the train's verdict, and see why when it does not?
// A: facts = resolveCars (the train's boarding envelope: draft · base · [hold]/land hold · freshness · same-head GREEN · the review door
//    reviewHoldOf incl. «not required» and delegated waivers · review FAIL · security repair) ⊕ intakeBlockers (the intake's culprit ·
//    receipt predates departure · repeat-cap) ⊕ the queue drop book → one `blocked` word the graph's decision node routes on.
//    enqueue = the queue's own flock transaction (a dead holder's lock is released by the kernel — a stale lock never blocks) ·
//    verify = read the line back · autopsy = one `train.op-enqueue-refused` row naming the cause in the train ledger.
// 세 얼굴: 관측 = train.jsonl `train.op-enqueue` / `train.op-enqueue-refused` ⊕ the graph run · 판단 근거 = the train's own judges
//   (live.resolveCars · green-intake intakeBlockers) · 수복과 인계 = refused → the row names the next door (pregate · review · new head) ·
//   repeat-cap → the graph's hitl node (the intake sends the same case to a human) · lock busy → fail, retry the run (no false OK).
import { readFileSync } from 'node:fs';
import { holdKeyNumber, warnInvalidHoldKey } from '../hold-keys.js';
import type { QueueDrop } from './queue-drop.js';
import { droppedHeadOf, queueDropReader } from './queue-drop.js';
import type { ResolveSkip } from './live.js';
import type { Car } from './plan.js';
import { parseQueue } from './queue.js';

/** The one word the graph's decision node routes on (flat · `blocked == none`). */
export type OpEnqueueBlock = 'none' | 'culprit' | 'predates_departure' | 'repeat_cap' | 'review_fail' | 'security' | 'held' | 'dropped'
  | 'head_moved' | 'skip' | 'transient' | 'unmeasured';

export interface OpEnqueueFacts {
  readonly pr: number;
  readonly head: string | null;
  readonly receipt: string | null;
  readonly blocked: OpEnqueueBlock;
  readonly why: string;
  /** the train asks a review of this head before it boards (land-review-hold.yaml · not a refusal) */
  readonly review_required: boolean;
}

/** The train's verdict on one PR → the graph's facts (pure: the live port reads resolveCars ⊕ intakeBlockers ⊕ the drop book). */
export function classifyOpEnqueue(input: {
  pr: number; head?: string | null;
  resolved: { cars: readonly Pick<Car, 'pr' | 'head' | 'receipt' | 'reviewRequired'>[]; skipped: readonly ResolveSkip[] };
  blockers: ReadonlyMap<number, string>;
  /** the queue drop book · 'unreadable' = the read failed (fail closed: the drop state is unknown → refused, never queued) */
  drops?: ReadonlyMap<number, QueueDrop> | 'unreadable';
}): OpEnqueueFacts {
  const { pr } = input;
  const car = input.resolved.cars.find(c => c.pr === pr);
  const asked = input.head?.trim().toLowerCase() || null;
  const base = (head: string | null, receipt: string | null, blocked: OpEnqueueBlock, why: string, reviewRequired = false): OpEnqueueFacts =>
    ({ pr, head, receipt, blocked, why, review_required: reviewRequired });
  if (!car) {
    const skip = input.resolved.skipped.find(s => s.pr === pr);
    if (!skip) return base(null, null, 'transient', 'the train resolved nothing for this PR (resolve unreadable)');
    const head = skip.hold?.head ?? null;
    // the security repair lane rides as «transient» for the serve (it stays queued) — for the OP it is the security lane's, not a retry
    if (skip.lane === 'repair') return base(head, null, 'security', skip.why);
    if (skip.transient) return base(head, null, 'transient', skip.why);
    if (skip.reviewFail) return base(head, null, 'review_fail', skip.why);
    if (skip.why.startsWith('held:') || skip.lane === 'held') return base(head, null, 'held', skip.why);
    return base(head, null, 'skip', skip.why);
  }
  if (asked && !car.head.toLowerCase().startsWith(asked)) {
    return base(car.head, car.receipt, 'head_moved', `asked head ${asked.slice(0, 12)} but the PR head is ${car.head.slice(0, 12)} — register the current head`);
  }
  // #47066 r1 m1/m3: the drop book is read first and fails closed — a dropped head is refused even when the intake would only ask a
  // human (repeat-cap), and an unreadable book never lets a PR through on an unknown drop state.
  if (input.drops === 'unreadable') return base(car.head, car.receipt, 'unmeasured', 'queue drop book unreadable — the drop state of this head is unknown (fail closed)');
  if (input.drops && droppedHeadOf(input.drops, pr, car.head)) {
    const row = input.drops.get(pr)!;
    return base(car.head, car.receipt, 'dropped', `dropped from the lane by ${row.by} at ${row.at}: ${row.why}`.slice(0, 300));
  }
  const intake = input.blockers.get(pr);
  if (intake) {
    const blocked: OpEnqueueBlock = intake.startsWith('culprit') ? 'culprit' : intake.startsWith('repeat-cap') ? 'repeat_cap' : 'predates_departure';
    return base(car.head, car.receipt, blocked, intake);
  }
  return base(car.head, car.receipt, 'none', car.reviewRequired ? 'boardable — the train asks the review of this head first' : 'boardable', car.reviewRequired === true);
}

/**
 * #47066 r1 m2 (TOCTOU): the verdict the graph routed on (`stored`) is judged again right before the write (`now`, read live in the
 * enqueue step) — between them a human may have waited at the hitl node. The head must be the same and the current verdict must still
 * admit: none · or repeat_cap that the hitl node approved (stored was repeat_cap too). Anything else = refused with the current cause.
 */
export function recheckOpEnqueue(stored: OpEnqueueFacts, now: OpEnqueueFacts): { ok: true; facts: OpEnqueueFacts } | { ok: false; facts: OpEnqueueFacts; why: string } {
  if (!stored.head || now.head !== stored.head) {
    return { ok: false, facts: { ...now, blocked: now.blocked === 'none' || now.blocked === 'repeat_cap' ? 'head_moved' : now.blocked },
      why: `head moved while waiting: judged ${(stored.head ?? '-').slice(0, 12)} · now ${(now.head ?? '-').slice(0, 12)}` };
  }
  if (now.blocked === 'none' || (now.blocked === 'repeat_cap' && stored.blocked === 'repeat_cap')) return { ok: true, facts: now };
  return { ok: false, facts: now, why: `the verdict changed while waiting (${stored.blocked} → ${now.blocked}): ${now.why}`.slice(0, 300) };
}

/** The drop book, fail closed: a read that throws (unreadable file · a directory · permissions) = 'unreadable' (#47066 r1b m3). */
export function readDropsFailClosed(file: string, reader: (file: string) => () => ReadonlyMap<number, QueueDrop> = queueDropReader): ReadonlyMap<number, QueueDrop> | 'unreadable' {
  try { return reader(file)(); } catch { return 'unreadable'; }
}

/** The land hold row of `pr`, fail closed (#47066 r1c should): readHolds() turns an unreadable / torn holds.json into «no holds» —
 *  here no file = no hold, but a file that does not read or parse = a refusal reason. */
export function readHoldFailClosed(file: string, pr: number, read: (f: string) => string = (f) => readFileSync(f, 'utf8')): string | null {
  let text: string;
  try { text = read(file); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'holds file unreadable (fail closed)'; }
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'holds file unparseable (fail closed)';
    let held: { reason?: string; by?: string } | null = null;
    for (const [key, value] of Object.entries(raw)) {
      const number = holdKeyNumber(key);
      if (number === null) { warnInvalidHoldKey(file, key); continue; }
      if (number === pr) {
        if (!value || typeof value !== 'object') return 'holds file unparseable (fail closed)';
        const h = value as { reason?: string; by?: string };
        if (!held || h.by?.trim().toUpperCase() === 'DIRECTOR') held = h;
      }
    }
    return held ? `${held.reason ?? 'hold'} (by ${held.by ?? '?'})` : null;
  } catch { return 'holds file unparseable (fail closed)'; }
}

/** The facts that can move between the recheck and the write, read again synchronously INSIDE the queue flock (#47066 r1b should):
 *  the drop book (fail closed) · a land hold row on the PR · the PR head in the shared snapshot. null = still clear · string = why not. */
export function underLockGuard(f: Pick<OpEnqueueFacts, 'pr' | 'head'>, ports: {
  drops(): ReadonlyMap<number, QueueDrop> | 'unreadable'; hold(pr: number): string | null; head(pr: number): string | null;
}): string | null {
  const drops = ports.drops();
  if (drops === 'unreadable') return 'queue drop book unreadable under the queue lock (fail closed)';
  if (f.head && droppedHeadOf(drops, f.pr, f.head)) return `head ${f.head.slice(0, 12)} was dropped from the lane`;
  const hold = ports.hold(f.pr);
  if (hold) return `land hold on #${f.pr}: ${hold}`.slice(0, 200);
  const head = ports.head(f.pr);
  if (!head) return 'PR head unreadable under the queue lock (fail closed)';
  if (f.head && head.toLowerCase() !== f.head.toLowerCase()) return `head moved to ${head.slice(0, 12)} under the queue lock`;
  return null;
}

export type QueuePort = { snapshot(): string; transact(update: (before: string) => string | undefined): boolean };

/** The OP's queue line: p0 (front lane) · the head token the intake and the train read · the receipt · who asked. */
export const opEnqueueNote = (f: Pick<OpEnqueueFacts, 'head' | 'receipt'>, by: string): string =>
  `p0 op-enqueue head=${f.head!.slice(0, 12)}${f.receipt ? ` receipt=${f.receipt.split('/').pop()}` : ''} by=${by}`.replace(/\s+/g, ' ').trim();

/** Write (or refresh) the PR's line under the queue's flock. busy = another writer holds it now — the run fails, never a false OK. */
export function opEnqueueWrite(queue: QueuePort, f: OpEnqueueFacts, by: string, guard?: () => string | null): { ok: true; line: string } | { ok: false; why: string } {
  if (f.blocked !== 'none' && f.blocked !== 'repeat_cap') return { ok: false, why: `not boardable: ${f.blocked}` };
  if (!f.head) return { ok: false, why: 'no head' };
  const line = `${f.pr}|${opEnqueueNote(f, by)}`;
  let refused: string | null = null;
  const locked = queue.transact(before => {
    // the last look, inside the flock: nothing that moved after the recheck can ride in
    try { refused = guard?.() ?? null; } catch (e) { refused = `guard unreadable (${String(e).slice(0, 100)}) — fail closed`; }
    if (refused) return undefined;
    const rows = before.split('\n').filter(l => l.trim() && Number(l.split('|', 1)[0]) !== f.pr);
    return [line, ...rows].join('\n') + '\n';
  });
  if (!locked) return { ok: false, why: 'queue lock busy (another writer holds it now) — run the graph again' };
  return refused ? { ok: false, why: refused } : { ok: true, line };
}

/** Read the line back: exactly one line for the PR, naming this head. */
export function opEnqueueVerify(queue: QueuePort, f: Pick<OpEnqueueFacts, 'pr' | 'head'>): { ok: boolean; why: string } {
  const lines = parseQueue(queue.snapshot()).filter(q => q.pr === f.pr);
  if (lines.length !== 1) return { ok: false, why: `queue has ${lines.length} lines for #${f.pr}` };
  const head = (f.head ?? '').slice(0, 12);
  return lines[0]!.note.includes(`head=${head}`) ? { ok: true, why: `#${f.pr} queued @${head}` } : { ok: false, why: `queue line for #${f.pr} names another head: ${lines[0]!.note.slice(0, 120)}` };
}

/** The next door for each refusal (what the autopsy row tells the OP to do). */
const NEXT: Readonly<Record<OpEnqueueBlock, string>> = {
  none: '-', culprit: 'repair the culprit on a new head (land-repair) or publish a new pregate GREEN',
  predates_departure: 'run pregate for this head and publish a new GREEN receipt', repeat_cap: 'a human approves the re-admission (hitl)',
  review_fail: 'fix the open musts on a new head, or a recorded waiver', security: 'the security repair lane owns it',
  held: 'lift the hold (eln land hold) or wait for it', dropped: 'a new head boards again', head_moved: 'run the graph with the current head',
  skip: 'see why (draft · base · receipt · conflict)', transient: 'retry the graph (GitHub / git read failed)',
  unmeasured: 'retry the graph once the queue drop book reads (fail closed)',
};

/** One ledger row naming why the OP enqueue stopped (autopsy). */
export function opEnqueueAutopsy(f: OpEnqueueFacts, stage: string, why?: string): Record<string, unknown> {
  return { event: 'train.op-enqueue-refused', pr: f.pr, ...(f.head ? { head: f.head.slice(0, 12) } : {}), stage, cause: f.blocked,
    why: (why ?? f.why).slice(0, 300), next: NEXT[f.blocked] ?? '-', infra: f.blocked === 'transient' || f.blocked === 'unmeasured' };
}

export function asOpEnqueueFacts(v: unknown): OpEnqueueFacts | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  return typeof r.pr === 'number' && typeof r.blocked === 'string' && typeof r.why === 'string' ? r as unknown as OpEnqueueFacts : null;
}
