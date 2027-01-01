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
import { tryThree, type TryRow } from './multi-os/try-three.js';
import { openThere, type OpenThere } from './multi-os/open-there.js';

// A guest that failed to restore must not be used again in this process.
const openThereUnavailable = new Set<string>();

function guestNetworkOff(run: PrlRun, guest: string): boolean | null {
  try {
    const result = run(['list', guest, '-i', '-j'], 30_000);
    if (result.status !== 0 || result.timedOut) return null;
    const rows = JSON.parse(result.stdout);
    if (!Array.isArray(rows) || rows.length !== 1) return null;
    const enabled = rows[0]?.Hardware?.net0?.enabled;
    return typeof enabled === 'boolean' ? !enabled : null;
  } catch { return null; }
}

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
  readonly fileToOpen?: { readonly path: string; readonly sha256: string; readonly bytes: number };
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
  readonly fileView?: OpenThere;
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
  readonly fileInVm?: {
    copyIn(guest: string, path: string): Promise<void>;
    read(guest: string): Promise<{ text: string; pngBase64: string | null }>;
  };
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

  if (task.fileToOpen && !deps.fileInVm) {
    return stop('task', 'the guest file reader is unavailable', 'A configured isolated guest reader is required');
  }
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
  const guestKey = `${target.host}\u0000${target.vm}`;
  if (openThereUnavailable.has(guestKey)) return stop('vm-select', 'the guest is unavailable after an earlier attempt', 'Inspect and reset the guest before using it again');
  if (task.fileToOpen) openThereUnavailable.add(guestKey);
  let fileView: OpenThere | undefined;
  const out = await withSnapshot<VmTaskOutcome>(target, safeRun, async () => {
    try {
      if (task.fileToOpen) {
        if (!deps.fileInVm) return { ok: false, unavailable: true, reason: 'The guest file reader is unavailable.' };
        fileView = await openThere(task.fileToOpen, {
          guest: target.vm,
          async cutNetwork(guest) {
            const r = safeRun(['set', guest, '--device-set', 'net0', '--disable'], 30_000);
            if (r.status !== 0 || r.timedOut) throw new Error('Network could not be disabled');
          },
          async networkOff(guest) { return guestNetworkOff(safeRun, guest); },
          copyIn: deps.fileInVm.copyIn,
          read: deps.fileInVm.read,
          async back(guest) {
            const r = safeRun(['snapshot-switch', guest, '--id', target.snapshot], 120_000);
            if (r.status !== 0 || r.timedOut) return false;
            const state = safeRun(['status', guest], 30_000);
            return state.status === 0 && !state.timedOut && /\b(?:stopped|suspended)\b/i.test(state.stdout);
          },
        });
        return { ok: fileView.status === 'read', unavailable: fileView.status === 'needs-human', reason: fileView.why };
      }
      return await deps.runInVm({ target, task });
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }, deps.prlUnstick, task.fileToOpen ? () => {
    const cut = safeRun(['set', target.vm, '--device-set', 'net0', '--disable'], 30_000);
    return cut.status === 0 && !cut.timedOut && guestNetworkOff(safeRun, target.vm) === true;
  } : undefined, null);
  const restore = {
    ok: out.restore.ok, state: clean(out.restore.state), ms: out.restore.ms,
    withinTarget: out.restore.ok && out.restore.ms <= policy.restoreTargetMs,
  };
  // A switch that landed is not a verified snapshot: the status query after it must also succeed.
  const snapshot = { ok: out.before.ok, state: clean(out.before.state) };
  if (task.fileToOpen && restore.ok && (!fileView || fileView.guestBack)) openThereUnavailable.delete(guestKey);
  if ('error' in out) {
    if (out.error === 'pre-start') {
      if (!restore.ok) return stop('snapshot-restore', 'the guest did not return to its snapshot', 'Inspect and reset the guest before using it again', { snapshot, restore });
      return card('rolled-back', 'task', 'The guest network could not be confirmed off. The file was not opened.', { snapshot, restore });
    }
    // A failed initial switch is not a rollback. A later rollback that did not land is reported first:
    // generic VM guidance would hide it.
    if (out.error !== 'snapshot-switch' && !restore.ok) return stop('snapshot-restore', 'the VM did not verify rollback, so the result is void',
      'Reset the VM to its clean snapshot, then ask again. Your PC was not touched', { snapshot, restore });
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
  // The initial status query failed (state unknown). A later task and restore cannot make that a pass.
  if (!snapshot.ok) return stop('snapshot-switch', 'the VM snapshot state could not be verified',
    'Check the VM host, then ask again. Your PC was not touched', { snapshot, restore });
  if (out.value.unavailable) {
    return stop('task', 'the VM could not verify task execution', 'Check guest connectivity and shared folders before retrying', { snapshot, restore });
  }
  if (!out.value.ok) {
    return card('rolled-back', 'task', `Rolled back to the snapshot in ${restore.ms} ms — ${out.value.reason}`, { snapshot, restore });
  }
  return card('done', 'done', `Worked in the VM and rolled back — ${out.value.reason}`, {
    snapshot, restore, ...(fileView ? { fileView, realPc: { touched: false, apply: 'not-offered' } as const } : {}), ...(out.value.receipt ? { receipt: { what: clean(out.value.receipt.what), diffs: copyResultDiffs(out.value.receipt.diffs), ...(out.value.receipt.sha256 && /^[a-f0-9]{64}$/iu.test(out.value.receipt.sha256) ? { sha256: out.value.receipt.sha256 } : {}) } } : {}),
  });
}

type ThreeWork = { ok: boolean; why: string; file: string | null; facts: Record<string, number> };

/** The resolver must supply three owned, isolated guests made from the same clean baseline. */
export async function runThreeReversibly(task: RiskyTask, ref: OutputRunRef, ways: readonly string[], deps: Omit<ReversibleDeps, 'vmTargetFor' | 'runInVm'> & {
  targets: readonly { vm: string; snapshot: string }[];
  signal?: AbortSignal;
  work: (target: PrlTarget, way: string, signal?: AbortSignal) => Promise<ThreeWork>;
  /** Observed additional capacity on the carrier, checked before each start. */
  fits?: () => number;
  ask: (rows: readonly TryRow[]) => Promise<number | null>;
  bring: (target: PrlTarget, file: string) => Promise<string>;
  report: (result: { rows: readonly TryRow[]; picked: number | null; brought: string | null; notBack: readonly string[] }) => Promise<void>;
}) {
  if (ways.length !== 3 || deps.targets.length !== 3 || new Set(deps.targets.map(t => t.vm)).size !== 3 || deps.targets.some(t => !t.vm || !t.snapshot) || new Set(deps.targets.map(t => t.snapshot)).size !== 1) throw new Error('Three distinct guests with the same clean snapshot are required');
  const running = new Map<string, { target: PrlTarget; work: () => Promise<ThreeWork>; release: () => void; done: Promise<ReversibleCard> }>();
  let index = 0;
  const result = await tryThree(ways, {
    signal: deps.signal,
    async start(way) {
      const meta = deps.targets[index++];
      let ready!: (target: PrlTarget | null) => void;
      const entered = new Promise<PrlTarget | null>(resolve => { ready = resolve; });
      let release!: () => void;
      const wait = new Promise<void>(resolve => { release = resolve; });
      let perform!: () => void;
      const requested = new Promise<void>(resolve => { perform = resolve; });
      let finish!: (value: ThreeWork) => void;
      const worked = new Promise<ThreeWork>(resolve => { finish = resolve; });
      const done = runReversibly(task, ref, { ...deps, vmTargetFor: () => meta, async runInVm({ target }) {
        ready(target);
        await requested;
        let outcome: ThreeWork;
        try { outcome = await deps.work(target, way, deps.signal); }
        catch { outcome = { ok: false, why: 'Work failed', file: null, facts: {} }; }
        finish(outcome);
        await wait;
        return { ok: outcome.ok, reason: outcome.why };
      } });
      void done.then(() => ready(null), () => ready(null));
      const target = await entered;
      if (!target) {
        const card = await done;
        running.set(meta.vm, { target: { host: '', ...meta }, work: async () => ({ ok: false, why: card.result, file: null, facts: {} }), release: () => {}, done });
        return { guest: meta.vm };
      }
      running.set(meta.vm, { target, work: async () => { perform(); return worked; }, release, done });
      return { guest: meta.vm };
    },
    async work(guest) { return running.get(guest)!.work(); },
    ...(deps.fits ? {
      fits: deps.fits,
      async park(guest: string) {
        const r = deps.prlRun(['suspend', guest], 120_000);
        if (r.status !== 0 || r.timedOut) return false;
        const s = deps.prlRun(['status', guest], 30_000);
        return s.status === 0 && !s.timedOut && /\b(?:suspended|stopped)\s*$/i.test(s.stdout);
      },
      async wake(guest: string) {
        const r = deps.prlRun(['resume', guest], 120_000);
        if (r.status !== 0 || r.timedOut) return false;
        const s = deps.prlRun(['status', guest], 30_000);
        return s.status === 0 && !s.timedOut && /\brunning\s*$/i.test(s.stdout);
      },
    } : {}),
    ask: deps.ask,
    async bring(guest, file) { return deps.bring(running.get(guest)!.target, file); },
    async back(guest) {
      const run = running.get(guest)!;
      run.release();
      const card = await run.done;
      return card.restore?.ok === true && card.restore.withinTarget === true;
    },
  });
  await deps.report(result);
  return result;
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
