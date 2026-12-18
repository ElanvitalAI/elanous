// ELAN-CAPSULE-TASK (대표 12-06 13:3x «판정국·리뷰 캡슐은 엘란이긴 한 거죠?» ⊕ Claude OP «캡슐 → 과제 엘란 · 리뷰도 같은 꼴»).
//
// S: judge-butler · review-loop scaled out through plain capsules — a spawned door command with no lease in the assignment door,
//    no body of its own, no memory and no brain. 12-06 success 0.02 · 0; nobody learned which failure shape repeated.
// C: the scale-out executor already owns the hard part (plan · lease · generation-fenced sign · retry/back-off/park · head gate ·
//    breaker — #42979). What a capsule lacked was being an Elan, not a second queue.
// Q: how does each leased capsule become a task Elan without a second scheduler, a second ledger or per-agent TS?
// A: a CapsuleDoorRunner decorator. For the work kinds agent.yaml names (`scale.elan: { template, kinds }`) a leased capsule starts
//    ONE task Elan of the template through `openTemplateElan` (= `eln elan run`: startElan · the one assignment door · its own ledger
//    claim · its own memory · the brain the runtime resolves). The Elan's goal is the door command itself; the capsule's outcome is
//    then read from the door's OWN evidence — the same-head pregate receipt dir (GREEN / RED) or the same-head review result file —
//    never from model text. The executor keeps signing (fenced), retry, park and reap exactly as before.
//    Placement: the body's host comes from the guardian's single placement door (`place` port — being built; null = the executor's
//    lease host as today). This file never picks a host.
//
// 세 얼굴: 관측 = the capsule receipt summary «elan <id> <verdict> · evidence …» ⊕ the Elan ledger row (`eln elan ls`) / 판단 근거 =
//   agent.yaml scale.elan ⊕ the door's same-head evidence file / 수복과 인계 = start refused (busy · brain blocked · template) →
//   the plain door runs this lease (the work never stalls on the Elan layer, the summary says why) · an Elan that dies or ends
//   without same-head evidence = a failed capsule → the executor's back-off / park / reap (#42979) · a lost lease (spot preempted ·
//   lease expired) aborts the Elan (stop) and the executor requeues.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { listPregateReceiptCandidates } from '../../commitment/pregate-receipt-dir.js';
import { customerNameRefusal } from '../receipt/customer-name.js';
import type { CapsuleDoorInvocation, CapsuleDoorOutcome, CapsuleDoorRunner, CapsuleDoorRunnerContext } from './capsule-executor.js';
import type { LeasedCapsule } from './index.js';

export interface ElanCapsuleSpec { readonly template: string; readonly kinds: readonly string[] }

/** The Elan a capsule starts (the subset of elan-cli openTemplateElan this runner reads). */
export interface CapsuleElanHandle {
  readonly id: string;
  readonly done: Promise<{ readonly id: string; readonly verdict: 'done' | 'failed'; readonly reason: string }>;
  stop(reason: string): void;
}
export type CapsuleElanStart = { readonly handle: CapsuleElanHandle; close(): void } | { readonly refused: string; readonly busy?: boolean; readonly permanent?: boolean };

export interface ElanCapsulePorts {
  start(template: string, req: { readonly goal: string; readonly items: readonly string[]; readonly doneWhen: readonly string[]; readonly owner: string; readonly area: Readonly<Record<string, string>> }): Promise<CapsuleElanStart>;
  /** The guardian's single placement door (TODO GUARDIAN-PLACEMENT-ONE-DOOR): the host this capsule's body runs on · null = keep
   *  the executor's lease host. This runner never chooses one itself. */
  place?(lease: LeasedCapsule, invocation: CapsuleDoorInvocation): string | null;
  /** The door's own same-head evidence written at or after `sinceMs` (null = none yet). */
  evidence(lease: LeasedCapsule, invocation: CapsuleDoorInvocation, sinceMs: number): CapsuleDoorOutcome | null;
  now(): number;
}

const head12 = (h: string): string => h.trim().slice(0, 12).toLowerCase();
const quote = (a: string): string => (/^[\w./:@=+-]+$/u.test(a) ? a : `'${a.replace(/'/gu, `'\\''`)}'`);

/** The work this runner can prove from evidence: a PR pregate (judge) or a PR review. A cell-only E4 run has no same-head file. */
export function elanEligible(lease: LeasedCapsule, invocation: CapsuleDoorInvocation, spec: ElanCapsuleSpec): boolean {
  if (!spec.kinds.includes(lease.item.kind)) return false;
  if (typeof lease.item.pr !== 'number' || !(lease.item.pr > 0) || !lease.item.head.trim()) return false;
  return invocation.door === 'land-graph-pregate' || invocation.door === 'self-review-remote';
}

/** The invocation with the placement door's host (when it named one) in place of the executor's `--host` value. */
export function placedInvocation(invocation: CapsuleDoorInvocation, host: string | null): CapsuleDoorInvocation {
  if (!host || host === invocation.host) return invocation;
  const args = [...invocation.args]; const i = args.indexOf('--host');
  if (i >= 0 && i + 1 < args.length) args[i + 1] = host;
  return { ...invocation, host, args };
}

/** The Elan's goal: the door command, run once, nothing else (the outcome is read from its evidence, not from this text). */
export function capsuleElanGoal(lease: LeasedCapsule, inv: CapsuleDoorInvocation): string {
  const what = inv.door === 'self-review-remote' ? `review PR ${lease.item.pr} at head ${head12(lease.item.head)}` : `pregate PR ${lease.item.pr} at head ${head12(lease.item.head)}`;
  return `Capsule ${lease.capsuleId} (${lease.item.kind}): ${what}. Run exactly this command once from the repository root, edit no file, ` +
    `push nothing, and finish with its last output lines verbatim: ${[inv.command, ...inv.args].map(quote).join(' ')}`;
}

/** Pure-ish: a pregate receipt dir for this PR@head written since `sinceMs` — GREEN = ok · RED = a red verdict (a real result). */
export function pregateEvidence(dirs: { readonly green: string; readonly red: string }, pr: number, head: string, sinceMs: number): CapsuleDoorOutcome | null {
  const prefix = `${pr}-${head12(head)}-`;
  const refusal = customerNameRefusal(dirs.red, pr, head);
  if (refusal) return refusal.at < sinceMs ? null : {
    ok: false, exitCode: 1, summary: `pregate RED customer-name ${refusal.dir}`, receiptPath: refusal.dir,
    verdict: 'red', reason: 'pregate-red', outcomeClass: 'judged',
  };
  // CUSTOMER-NAME-RECEIPT-CANONICAL: a GREEN lane counts only when its canonical receipt.json passes the one GREEN rule the waiter
  // and triage read (listPregateReceiptCandidates) — an unreadable / broken / red receipt is never this head's current GREEN.
  const readableGreen = new Set(listPregateReceiptCandidates(dirs.green, pr, head).map((c) => c.lane));
  const newest = (dir: string, onlyReadable = false): string | null => {
    if (!existsSync(dir)) return null;
    let best: { p: string; m: number } | null = null;
    for (const n of readdirSync(dir)) {
      if (!n.startsWith(prefix) || n.startsWith(prefix + 'customer-name.')) continue;
      if (onlyReadable && !readableGreen.has(n)) continue;
      const p = join(dir, n); let m = 0; try { m = statSync(p).mtimeMs; } catch { continue; }
      if (m >= sinceMs && (!best || m > best.m)) best = { p, m };
    }
    return best?.p ?? null;
  };
  const green = newest(dirs.green, true); const red = newest(dirs.red);
  if (green && (!red || statSync(green).mtimeMs >= statSync(red).mtimeMs)) return { ok: true, exitCode: 0, summary: `pregate GREEN ${green}`, receiptPath: green, verdict: 'green' };
  if (red) return { ok: false, exitCode: 1, summary: `pregate RED ${red}`, receiptPath: red, verdict: 'red', reason: 'pregate-red', outcomeClass: 'judged' }; // CAPSULE-OUTCOME-CLASS (#43006): a red is this head's result
  const other = newerOtherHead([dirs.green, dirs.red], `${pr}-`, prefix, sinceMs);
  return other ? { ok: false, exitCode: 1, summary: `pregate receipt is for another head (${other}) — PR ${pr} moved off ${head12(head)}`, reason: 'stale-head', outcomeClass: 'permanent' } : null;
}

/** A receipt of the same PR for ANOTHER head written since `sinceMs` (the PR moved while the capsule ran) — its name, or null. */
function newerOtherHead(dirs: readonly string[], prPrefix: string, samePrefix: string, sinceMs: number): string | null {
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const n of readdirSync(dir)) {
      if (!n.startsWith(prPrefix) || n.startsWith(samePrefix)) continue;
      try { if (statSync(join(dir, n)).mtimeMs >= sinceMs) return n; } catch { /* vanished */ }
    }
  }
  return null;
}

/** Pure-ish: the review result file for this PR@head written since `sinceMs` — the same validity rule as the plain door. */
export function reviewEvidence(dir: string, pr: number, head: string, sinceMs: number): CapsuleDoorOutcome | null {
  const p = join(dir, `pr-${pr}-${head12(head)}.json`);
  let fresh = false;
  try { fresh = existsSync(p) && statSync(p).mtimeMs >= sinceMs; } catch { fresh = false; }
  if (!fresh) {
    // no fresh same-head result: the review ran but pinned another head (the PR moved) = stale, never signed (Terra #43005 r1 · r2)
    const other = newerOtherHead([dir], `pr-${pr}-`, `pr-${pr}-${head12(head)}.`, sinceMs);
    return other ? { ok: false, exitCode: 1, summary: `review result is for another head (${other}) — PR ${pr} moved off ${head12(head)}`, reason: 'stale-head', outcomeClass: 'permanent' } : null;
  }
  let j: Record<string, unknown> | null = null;
  try { j = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { return { ok: false, exitCode: 1, summary: `review result unreadable ${p}`, reason: 'review-result-mismatch' }; }
  const valid = j.reviewed === true && String(j.pr) === String(pr) && String(j.headCommit ?? '').toLowerCase().startsWith(head12(head));
  const verdict = typeof j.verdict === 'string' ? j.verdict : undefined;
  return valid ? { ok: true, exitCode: 0, summary: `review ${verdict ?? 'done'} ${p}`, receiptPath: p, ...(verdict ? { verdict } : {}) }
    : { ok: false, exitCode: 1, summary: `review result not for PR ${pr}@${head12(head)} (${p})`, reason: 'stale-head', outcomeClass: 'permanent' };
}

/**
 * The Elan's organ-count stop (kit elan-life budgetOver: `steps >= organsMax && a unit unfinished`) → «budget: organs <steps> ≥ <max>».
 * Terra #43807 r1: it does NOT mean «capacity wait» in general — steps ≥ 1 is «an organ ran the door and the unit did not finish»
 * (no review result · door crash), a real failure. Only steps 0 (no organ ever ran the door) is the host's, not the item's.
 */
export const ORGANS_BUDGET_REFUSAL = /^budget: organs (\d+) ≥ \d+/;
/** infra only when the organ-count stop came before any organ ran the door (steps 0) · anything else stays a counted failure. */
export function organsBudgetNeverRan(reason: string): boolean {
  const m = ORGANS_BUDGET_REFUSAL.exec(reason);
  return m !== null && Number(m[1]) === 0;
}

/** The decorator: eligible leases run as task Elans · everything else (and a refused start) runs through `inner` unchanged. */
export function elanCapsuleRunner(inner: CapsuleDoorRunner, spec: ElanCapsuleSpec, ports: ElanCapsulePorts): CapsuleDoorRunner {
  return {
    async run(ctx: CapsuleDoorRunnerContext): Promise<CapsuleDoorOutcome> {
      if (!elanEligible(ctx.lease, ctx.invocation, spec)) return inner.run(ctx);
      let host: string | null = null;
      try { host = ports.place?.(ctx.lease, ctx.invocation) ?? null; } catch { host = null; }
      const invocation = placedInvocation(ctx.invocation, host);
      const since = ports.now();
      let started: CapsuleElanStart;
      try {
        started = await ports.start(spec.template, { goal: capsuleElanGoal(ctx.lease, invocation), items: [String(ctx.lease.item.pr)], doneWhen: ['probe:door-ran'], // an Elan without done-when never starts (live smoke 12-06)
          owner: `capsule:${ctx.lease.capsuleId}`, area: { capsule: ctx.lease.shardKey } });
      } catch (e) { started = { refused: e instanceof Error ? e.message : String(e) }; }
      if ('refused' in started) {
        const plain = await inner.run({ ...ctx, invocation });
        return { ...plain, summary: `elan start refused (${started.refused.slice(0, 120)}) → plain door · ${plain.summary}`.slice(0, 300) };
      }
      const { handle, close } = started;
      const onAbort = (): void => { try { handle.stop(`capsule ${ctx.lease.capsuleId} aborted (lease lost · preempted · expired)`); } catch { /* the Elan ends itself */ } };
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      if (ctx.signal.aborted) onAbort(); // the lease was lost while the Elan was starting (Terra #43005 r1)
      try {
        let r: { id: string; verdict: string; reason: string };
        try { r = await handle.done; } catch (e) {
          return { ok: false, exitCode: 1, summary: `elan ${handle.id} died: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), reason: 'elan-died' };
        }
        if (ctx.signal.aborted) return { ok: false, exitCode: 130, summary: `elan ${r.id} stopped — capsule aborted`, reason: 'aborted', outcomeClass: 'infra' }; // lease lost: no attempt spent
        // a failed Elan is a failed capsule even when a receipt exists (it may not be this run's) — Terra #43005 r1
        // REVIEW-LOOP-SCALE-ORGANS-BUDGET: an organ-count stop before any organ ran the door («organs 0 ≥ n») is the host's —
        // infra (no attempt spent · out of capsuleHealth; the executor caps infra streaks). Once an organ ran the door and the
        // unit stayed unfinished («organs 1 ≥ 1») it is this item's failure: attempts · failStreak · breaker count it (Terra #43807 r1).
        if (r.verdict !== 'done') return { ok: false, exitCode: 1, summary: `elan ${r.id} failed (${r.reason.slice(0, 160)})`.slice(0, 300), reason: 'elan-failed',
          ...(organsBudgetNeverRan(r.reason) ? { outcomeClass: 'infra' as const } : {}) };
        let ev: CapsuleDoorOutcome | null = null;
        try { ev = ports.evidence(ctx.lease, invocation, since); } catch { ev = null; }
        if (ev) return { ...ev, summary: `elan ${r.id} ${r.verdict} · ${ev.summary}`.slice(0, 300) };
        return { ok: false, exitCode: 1, summary: `elan ${r.id} ${r.verdict} (${r.reason.slice(0, 120)}) · no same-head evidence`.slice(0, 300), reason: 'elan-no-evidence' };
      } finally { ctx.signal.removeEventListener('abort', onAbort); try { close(); } catch { /* already closed */ } }
    },
  };
}

/** The live ports: `eln elan run`'s own path (openTemplateElan) in the land repo · evidence = RES pregate receipts ⊕ review results. */
export function liveElanCapsulePorts(o: { readonly cwd?: string; readonly seatStateRoot: string; readonly reviewResultsDir: string }): ElanCapsulePorts {
  return {
    async start(template, req) {
      const { openTemplateElan } = await import('../../loop-agent/v5/elan-cli.js');
      return openTemplateElan(template, { goal: req.goal, items: [...req.items], doneWhen: [...req.doneWhen], owner: req.owner, area: { ...req.area } }, { ...(o.cwd ? { cwd: o.cwd } : {}) });
    },
    place: () => null, // GUARDIAN-PLACEMENT-ONE-DOOR (being built) — call it here when it lands; until then the executor's lease host stands
    evidence(lease, inv, sinceMs) {
      const pr = lease.item.pr!;
      if (inv.door === 'self-review-remote') return reviewEvidence(o.reviewResultsDir, pr, lease.item.head, sinceMs);
      const ev = join(o.seatStateRoot, 'RES', 'evidence');
      return pregateEvidence({ green: join(ev, 'PREGATE-GREEN'), red: join(ev, 'PREGATE-RED') }, pr, lease.item.head, sinceMs);
    },
    now: () => Date.now(),
  };
}
