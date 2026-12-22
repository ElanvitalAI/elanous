// RTCU-REVERSIBLE-COMPUTER (0.4.22 · P1 · CEO 12-21 directive wave).
//
// S: the cross-OS cell already runs a Windows hand inside a Parallels snapshot, but only for one scripted collaboration.
// C: a risky task (install · setting change · an app never seen before) had no door of its own — nothing said it must try a
//    disposable VM first, and a VM that would not roll back could be read as «fine, run it on the real PC».
// Q: how does risky work become reversible — and what happens when the VM or the rollback itself fails?
// A: `runReversibly` runs the task only inside `withSnapshot` on an `experiment:allowed` ledger host, brings back the result
//    and receipt, and returns ONE card. Failure → rolled back + reason. Unreachable VM / failed rollback → needs-human; the
//    real PC is never the fallback. `applyToRealPc` is the only door to the real PC and needs the user's confirmation.
//
// 세 얼굴 — 관측: the card (status · restore state/ms · realPc.touched) ⊕ 판단 근거: graphs/policies/reversible-computer.yaml
//   (risky kinds · rollback goal) + world-ledger tags · 수복과 인계: rolled-back (VM restored, reason on the card) /
//   needs-human (what is blocked + one action for the person).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { redactSecretText } from '../debug/secret-redaction.js';
import { withSnapshot, type PrlRun, type PrlTarget, type PrlUnstick } from '../land-graph/win-scenario-prlctl-transport.js';
import { selectExperimentVmHost, type SelectedVmHost } from './cross-os-one-mac.js';
import { copyResultDiffs, type VmResultDiff } from './vm-result-diff.js';
import type { OutputRunRef } from './output-first-card.js';

const DEFAULT_POLICY_PATH = resolve(import.meta.dir, '../../graphs/policies/reversible-computer.yaml');

export interface ReversiblePolicy {
  readonly selector: string;
  readonly restoreTargetMs: number;
  readonly riskyKinds: readonly string[];
  readonly reasonMaxChars: number;
}

/** Fail-closed on shape, clamp on range: the one policy source for this door. */
export function loadReversiblePolicy(path = DEFAULT_POLICY_PATH): ReversiblePolicy {
  const doc = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  const num = (v: unknown, f: string, lo: number, hi: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`reversible-computer policy ${f}: number required`);
    return Math.min(hi, Math.max(lo, Math.round(v)));
  };
  const kinds = doc?.risky_kinds;
  if (!Array.isArray(kinds) || !kinds.length || !kinds.every(k => typeof k === 'string' && /^[a-z][a-z0-9-]{0,39}$/u.test(k))) {
    throw new Error('reversible-computer policy risky_kinds: non-empty list of kind ids required');
  }
  return {
    selector: typeof doc?.selector === 'string' ? doc.selector.trim() : '',
    restoreTargetMs: num(doc?.restore_target_ms, 'restore_target_ms', 500, 120_000),
    riskyKinds: kinds as string[],
    reasonMaxChars: num(doc?.reason_max_chars, 'reason_max_chars', 40, 400),
  };
}

export interface RiskyTask {
  /** One of the policy's `risky_kinds`. */
  readonly kind: string;
  readonly say: string;
}

export interface VmTaskOutcome {
  readonly ok: boolean;
  readonly reason: string;
  readonly unavailable?: boolean;
  /** What comes out of the VM when the task worked: a receipt and explicit text diffs, never a guest filesystem or machine state. */
  readonly receipt?: { readonly what: string; readonly sha256?: string; readonly diffs?: readonly VmResultDiff[] };
}

export type ReversibleStatus = 'done' | 'rolled-back' | 'needs-human';

export interface ReversibleCard {
  readonly kind: 'reversible-card';
  readonly ref: OutputRunRef;
  readonly status: ReversibleStatus;
  readonly title: string;
  readonly result: string;
  readonly step: 'policy' | 'vm-select' | 'snapshot-switch' | 'resume' | 'task' | 'snapshot-restore' | 'done';
  readonly receipt?: VmTaskOutcome['receipt'];
  readonly snapshot?: { readonly ok: boolean; readonly state: string };
  readonly restore?: { readonly ok: boolean; readonly state: string; readonly ms: number; readonly withinTarget: boolean };
  /** The run itself never touches the real PC; applying the result there waits for the user. */
  readonly realPc: { readonly touched: false; readonly apply: 'awaiting-user-confirm' | 'not-offered' };
  readonly blocked?: { readonly what: string; readonly humanAction: string };
}

export interface ReversibleDeps {
  readonly eligible?: (host: SelectedVmHost) => boolean;
  readonly prlRun: PrlRun;
  readonly prlUnstick?: PrlUnstick;
  readonly stateRoot?: string;
  readonly ledgerPath?: string;
  readonly policy?: ReversiblePolicy;
  /** Resolves the Parallels VM and clean snapshot for a ledger-selected host (no host literals in code). */
  readonly vmTargetFor: (selected: SelectedVmHost) => Pick<PrlTarget, 'vm' | 'snapshot'> | null;
  /** The task body. It receives only the VM target — there is no real-PC handle to reach for. */
  readonly runInVm: (ctx: { readonly target: PrlTarget; readonly task: RiskyTask }) => Promise<VmTaskOutcome>;
  readonly now?: () => Date;
}

export async function runReversibly(task: RiskyTask, ref: OutputRunRef, deps: ReversibleDeps): Promise<ReversibleCard> {
  const policy = deps.policy ?? loadReversiblePolicy();
  const clean = (t: string): string => redactSecretText(t).replace(/\s+/gu, ' ').trim().slice(0, policy.reasonMaxChars);
  const title = clean(task.say) || '(empty request)';
  const card = (status: ReversibleStatus, step: ReversibleCard['step'], result: string, extra: Partial<ReversibleCard> = {}): ReversibleCard => ({
    kind: 'reversible-card', ref: { ...ref }, status, title, result: clean(result), step,
    realPc: { touched: false, apply: status === 'done' ? 'awaiting-user-confirm' : 'not-offered' }, ...extra,
  });
  const stop = (step: ReversibleCard['step'], what: string, humanAction: string, extra: Partial<ReversibleCard> = {}): ReversibleCard =>
    card('needs-human', step, `Needs a person — ${what}`, { blocked: { what: clean(what), humanAction: clean(humanAction) }, ...extra });

  if (!policy.riskyKinds.includes(task.kind)) {
    return stop('policy', `task kind «${clean(task.kind)}» is not covered by the sandbox policy`, 'Ask for a covered task kind or run it yourself');
  }
  const selected = selectExperimentVmHost({
    eligible: deps.eligible, stateRoot: deps.stateRoot, ledgerPath: deps.ledgerPath, selector: policy.selector || undefined, now: deps.now?.(),
  });
  let vmMeta;
  try {
    vmMeta = selected ? deps.vmTargetFor(selected) : null;
  } catch {
    return stop('vm-select', 'the VM could not be reserved', 'Check the VM lock and clean snapshot, then try again');
  }
  if (!selected || !vmMeta?.vm || !vmMeta.snapshot) {
    return stop('vm-select', 'no VM host with the experiment:allowed tag and a clean snapshot is available',
      'Register an experiment:allowed host with its VM snapshot, then ask again. Your PC was not touched');
  }
  const target: PrlTarget = { host: selected.host, vm: vmMeta.vm, snapshot: vmMeta.snapshot };

  const safeRun: PrlRun = (args, ms) => {
    try {
      const r = deps.prlRun(args, ms);
      if (!r.timedOut) return r;
    } catch { /* Treat transport errors as failed calls so rollback can still run. */ }
    return { status: null, stdout: '' };
  };
  const out = await withSnapshot<VmTaskOutcome>(target, safeRun, async () => {
    try {
      return await deps.runInVm({ target, task });
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }, deps.prlUnstick);
  const restore = {
    ok: out.restore.ok, state: clean(out.restore.state), ms: out.restore.ms,
    withinTarget: out.restore.ok && out.restore.ms <= policy.restoreTargetMs,
  };
  const snapshot = { ok: out.before.switched, state: clean(out.before.state) };
  if ('error' in out) {
    // The guest never opened: the real PC is NOT the fallback.
    const step = out.error === 'snapshot-switch' ? 'snapshot-switch' : 'resume';
    return stop(step, out.error === 'snapshot-switch' ? 'the VM snapshot could not be switched' : 'the VM did not start',
      'Check the VM host, then ask again. Your PC was not touched', { snapshot, restore });
  }
  if (!restore.ok || !restore.withinTarget) {
    // A VM that did not go back to its snapshot cannot vouch for anything: the result is void, nothing is carried out.
    return stop('snapshot-restore', `the VM did not verify rollback within the time budget (${clean(restore.state)}), so the result is void`,
      'Reset the VM to its clean snapshot, then ask again. Your PC was not touched', { snapshot, restore });
  }
  if (out.value.unavailable) {
    return stop('task', 'the VM could not verify task execution', 'Check guest connectivity and shared folders before retrying', { snapshot, restore });
  }
  if (!out.value.ok) {
    return card('rolled-back', 'task', `Rolled back to the snapshot in ${restore.ms} ms — ${out.value.reason}`, { snapshot, restore });
  }
  return card('done', 'done', `Worked in the VM and rolled back — ${out.value.reason}`, {
    snapshot, restore, ...(out.value.receipt ? { receipt: { what: clean(out.value.receipt.what), diffs: copyResultDiffs(out.value.receipt.diffs), ...(out.value.receipt.sha256 && /^[a-f0-9]{64}$/iu.test(out.value.receipt.sha256) ? { sha256: out.value.receipt.sha256 } : {}) } } : {}),
  });
}

// Cards live in the issuing process; claim before awaiting the executor to reject double clicks.
const attemptedCards = new WeakSet<ReversibleCard>();

/** The only door to the real PC: a finished card plus the user's explicit confirmation. Anything else changes nothing. */
export async function applyToRealPc(
  card: ReversibleCard,
  confirmation: { readonly confirmed: boolean },
  apply: (receipt: NonNullable<ReversibleCard['receipt']>) => Promise<void>,
): Promise<{ readonly applied: boolean; readonly why: string }> {
  if (card.status !== 'done' || !card.restore?.ok || !card.restore.withinTarget || !card.receipt) return { applied: false, why: 'only a finished run with a receipt can be applied' };
  if (confirmation.confirmed !== true) return { applied: false, why: 'waiting for the user to confirm' };
  if (attemptedCards.has(card)) return { applied: false, why: 'this card has already been attempted; verify the PC before a new run' };
  attemptedCards.add(card);
  try {
    await apply(card.receipt);
  } catch {
    return { applied: false, why: 'PC execution was not verified; inspect the PC before a new run' };
  }
  return { applied: true, why: 'applied after the user confirmed' };
}
