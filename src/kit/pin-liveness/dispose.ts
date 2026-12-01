// kit/pin-liveness/dispose — PIN-LIVENESS-ONE: the ONE way a suspect pin is disposed, for every kind.
//
// S: sweepPins only judged; each holder disposed (or not) its own way · an earlier fence prototype left a crash-held lock
//    nobody could clear, and nothing re-read the evidence between the sweep and the removal (a resumed owner lost its work).
// C: disposal is the only step that can lose work, so it must be the same careful steps for every kind.
// Q: what does «dispose a suspect pin» do, in what order, and what stops it?
// A: `disposePin` — ① fence the pin (one writer · a crash-held lock is recovered only when its holder pid is dead on this
//    host) ② RE-READ the evidence and judge again (resume beats expiry · a read fault keeps the pin) ③ plan ④ archive first
//    when the plan says so (a failed archive keeps the original) ⑤ a destructive step runs only with approval — otherwise the
//    pin is «proposed» ⑥ the door. Every step is a journal row, so a restart resumes from the last step and reuses the archive.
//
// 세 얼굴: 관측 = DisposeOutcome per pin ⊕ the journal (jsonl) / 판단 근거 = the fresh verdict under the fence ⊕ the plan ⊕
//          the approval predicate / 수복과 인계 = the kind's port (its existing door) · a kept pin names why it was kept.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { judgePinWith, type LivenessRule, type PinSpec, type PinVerdict } from './index.js';

/** What a kind's plan must say for the executor. `keep` = the plan itself refuses (open PR · unreadable count …). */
export interface ExecPlan { readonly id: string; readonly destructive: boolean; readonly archive?: boolean; readonly keep?: boolean; readonly why: string }

export interface DisposePort<T, P extends ExecPlan> {
  readonly spec: PinSpec<T>;
  /** An ended pin of this kind still exists physically (a landed branch) — its end ritual is this dispose. Default false:
   *  an ended pin has already left (its holder removed it). */
  readonly disposeEnded?: boolean;
  /** Re-read this pin's facts NOW (under the fence). A throw = the evidence could not be read → the pin is kept. */
  recheck(t: T): T;
  plan(t: T, v: PinVerdict): P;
  /** Keep the pin's unique work (archive ref · snapshot). Idempotent: called again after a restart with the earlier receipt. */
  archive?(t: T, p: P, earlier: string | null): string;
  /** The holder's existing door. `archived` = the archive receipt (null when the plan needs none). */
  dispose(t: T, p: P, archived: string | null): unknown;
}

export type DisposeOutcome =
  | 'disposed' | 'proposed' | 'recovered' | 'ended'
  | 'kept-unknown' | 'kept-read-failed' | 'kept-archive-failed' | 'kept-fenced' | 'kept-plan' | 'dispose-failed';
export interface DisposeResult { readonly id: string; readonly outcome: DisposeOutcome; readonly why: string; readonly archived: string | null; readonly verdict: PinVerdict | null }

// ── journal ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type JournalStep = 'fenced' | 'archived' | 'disposing' | 'done' | 'kept';
export interface JournalRow { readonly id: string; readonly step: JournalStep; readonly at: string; readonly archived?: string | null; readonly outcome?: DisposeOutcome }
export interface DisposeJournal { append(row: JournalRow): void; last(id: string): JournalRow | null; rows(): readonly JournalRow[] }

export function fileJournal(path: string): DisposeJournal {
  const read = (): JournalRow[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as JournalRow]; } catch { return []; } }) : []);
  return {
    append: (row) => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify(row)}\n`); },
    last: (id) => read().filter((r) => r.id === id).at(-1) ?? null,
    rows: read,
  };
}

/** Pins whose last journal row is mid-way (fenced · archived · disposing) — the restart work list. */
export function unfinished(j: DisposeJournal): JournalRow[] {
  const last = new Map<string, JournalRow>();
  for (const r of j.rows()) last.set(r.id, r);
  return [...last.values()].filter((r) => r.step !== 'done' && r.step !== 'kept');
}

// ── fence ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface FenceOwner { readonly pid: number; readonly host: string; readonly at: string }
export interface DisposeFence { acquire(id: string): boolean; release(id: string): void }

const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** A lock folder per pin. A held lock is never stolen — unless its owner is on THIS host and its pid is dead (a crashed
 *  disposer); then it is moved aside (kept for the record) and taken. Another host's lock is never judged from here. */
export function dirFence(root: string, self: FenceOwner = { pid: process.pid, host: hostname(), at: new Date().toISOString() }, alive = pidAlive): DisposeFence {
  const dirOf = (id: string): string => join(root, createHash('sha256').update(id).digest('hex').slice(0, 24));
  const take = (dir: string): boolean => {
    try { mkdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e; }
    writeFileSync(join(dir, 'owner.json'), JSON.stringify(self));
    return true;
  };
  return {
    acquire(id) {
      mkdirSync(root, { recursive: true });
      const dir = dirOf(id);
      if (take(dir)) return true;
      let owner: FenceOwner | null = null;
      try { owner = JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8')) as FenceOwner; } catch { owner = null; }
      // no owner file = a holder between mkdir and write, or a crash right there: unknown → never stolen.
      if (!owner || owner.host !== self.host || owner.pid === self.pid || alive(owner.pid)) return false;
      try { renameSync(dir, `${dir}.stale-${owner.pid}-${Date.now()}`); } catch { return false; }
      return take(dir);
    },
    release(id) { rmSync(dirOf(id), { recursive: true, force: true }); },
  };
}

// ── the executor ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DisposeContext {
  readonly rule: LivenessRule;
  readonly nowMs: number;
  readonly fence: DisposeFence;
  readonly journal: DisposeJournal;
  /** The approval boundary: a destructive plan runs only when this says yes. Default = nobody approved. */
  readonly approve?: (plan: ExecPlan) => boolean;
}

/** Whether a sweep verdict goes to the executor: suspect · or ended when the kind's end ritual is the dispose. */
export const needsDispose = (v: PinVerdict, port: Pick<DisposePort<unknown, ExecPlan>, 'disposeEnded'>): boolean => v.state === 'suspect' || (v.state === 'ended' && port.disposeEnded === true);

/** Dispose ONE pin the sweep judged suspect. Never throws for a port fault (it is the outcome). */
export function disposePin<T, P extends ExecPlan>(t: T, port: DisposePort<T, P>, ctx: DisposeContext): DisposeResult {
  const id = port.spec.id(t);
  const stamp = (): string => new Date(ctx.nowMs).toISOString();
  if (!ctx.fence.acquire(id)) return { id, outcome: 'kept-fenced', why: 'another disposer holds this pin', archived: null, verdict: null };
  let archived: string | null = null;
  let crashed = false;
  const keep = (outcome: DisposeOutcome, why: string, verdict: PinVerdict | null): DisposeResult => {
    ctx.journal.append({ id, step: 'kept', at: stamp(), archived, outcome });
    return { id, outcome, why, archived, verdict };
  };
  try {
    const earlier = ctx.journal.last(id);
    const resumed = earlier && earlier.step !== 'done' && earlier.step !== 'kept' ? earlier : null;
    archived = resumed?.archived ?? null;
    ctx.journal.append({ id, step: 'fenced', at: stamp(), archived });
    // ② the evidence again, under the fence — a resume between the sweep and now wins.
    let fresh: T;
    try { fresh = port.recheck(t); } catch (e) { return keep('kept-read-failed', `evidence unreadable: ${msg(e)}`, null); }
    const v = judgePinWith(fresh, port.spec, ctx.rule, ctx.nowMs);
    if (v.state === 'ended' && !port.disposeEnded) return keep('ended', `end ritual ${v.basis}`, v);
    if (v.state === 'unknown') return keep('kept-unknown', 'no readable evidence — a read fault is not an exit', v);
    if (v.state !== 'suspect' && v.state !== 'ended') return keep('recovered', `fresh evidence (${v.basis}) · ${v.state}`, v);
    // ③ plan
    const plan = port.plan(fresh, v);
    if (plan.keep) return keep('kept-plan', plan.why, v);
    // ④ archive first
    if (plan.archive) {
      if (!port.archive) return keep('kept-archive-failed', 'plan needs an archive but the kind has none', v);
      try { archived = port.archive(fresh, plan, archived); } catch (e) { archived = null; return keep('kept-archive-failed', `archive failed — original kept: ${msg(e)}`, v); }
      ctx.journal.append({ id, step: 'archived', at: stamp(), archived });
    }
    // ⑤ the approval boundary
    if (plan.destructive && !(ctx.approve?.(plan) ?? false)) return keep('proposed', `destructive · awaiting approval · ${plan.why}`, v);
    // ⑥ the door
    ctx.journal.append({ id, step: 'disposing', at: stamp(), archived });
    try { port.dispose(fresh, plan, archived); } catch (e) {
      if (e instanceof SimCrash) throw e; // a simulated process death: no journal row, the fence stays held
      return keep('dispose-failed', `door failed: ${msg(e)}`, v);
    }
    ctx.journal.append({ id, step: 'done', at: stamp(), archived, outcome: 'disposed' });
    return { id, outcome: 'disposed', why: plan.why, archived, verdict: v };
  } catch (e) {
    if (e instanceof SimCrash) { crashed = true; throw e; }
    return keep('dispose-failed', msg(e), null);
  } finally {
    if (!crashed) ctx.fence.release(id);
  }
}

/** Only for the sim world: a port throws this to model the process dying mid-step (no cleanup runs). */
export class SimCrash extends Error {
  constructor(where: string) { super(`sim crash at ${where}`); }
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ── KPI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** «근거 없는 피닝 수» — pins still standing whose evidence has run out (suspect and not disposed). Unknown is reported apart
 *  (a read fault · not a pin «without evidence» we may dispose). */
export function unevidencedPins(verdicts: Iterable<PinVerdict>, disposedIds: ReadonlySet<string> = new Set()): { suspect: number; unknown: number } {
  let suspect = 0; let unknown = 0;
  for (const v of verdicts) {
    if (disposedIds.has(v.id)) continue;
    if (v.state === 'suspect') suspect++;
    else if (v.state === 'unknown') unknown++;
  }
  return { suspect, unknown };
}
