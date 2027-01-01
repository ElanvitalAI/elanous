// RTCU-NATIVE-EXECUTE-THROUGH-GATE — the real-host ComputerUseHost (REALTIME-COMPUTER-USE §8.2).
// Observation: every command the host is handed is written to the screen ledger before and after its input.
// Judgment: the supervisor gate (computer-use.ts · plan → verdict → single execute) is the only caller of execute;
//   the host re-checks the policy verb allowlist (graphs/policies/computer-use.yaml) as a second fence.
// Recovery and handoff: no backend or no ledger → bind refuses (fail-closed, zero brain and input calls) ·
//   abort → the in-flight input is cancelled and nothing is applied · a ledger fault before the input → not applied ·
//   a ledger fault after the input → applied-unrecorded (applied · retry false) · a backend failure or throw after
//   delivery started → applied-unknown (retry false) · either way later commands fail closed
//   (shared outcome: computer-use-action-outcome.ts).
//
// The single exit to OS input is NativeInputBackend.apply. The Windows (SendInput ⊕ UIA) and macOS
// (CGEvent ⊕ AX) backends receive one reviewed snapshot. Only synthetic receivers handle dry-run commands.
import { createHash } from 'node:crypto';
import { verifyScreenStep, unavailableScreenStep, type ScreenStepVerification } from '../../rtcu/screen-step-verification.js';
import { windowsJobReadiness, type SubCaptainPowerPort } from '../../rtcu/windows-job-readiness.js';
import { debug } from '../../debug/log.js';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { HAND_HELD, handHold } from '../../browser-shared/hand-hold.js';
import { holdHandStop } from '../../rtcu/hand-stop.js';
import { acquireLockAsync } from '../../storage/file-lock.js';
import { desktopOnly } from '../../platform/desktop-only.js';
import type { ScreenFrame, ScreenLedgerWriter as DesktopLedger } from '../../../apps/desktop/src/computer-use-ledger.js';
import { screenLedgerPolicy } from '../../rtcu/screen-ledger-policy.js';
import type { GateInputBackend, NativeHandDeps } from '../../../apps/desktop/src/computer-use-engine.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { ComputerUseHost } from './computer-use.js';
import { afterApply, afterAttempt, cancelled, mustStop, type ActionOutcome } from './computer-use-action-outcome.js';
import { consumeDelivery, loadSupervisorPolicy } from './computer-use-supervisor.js';
import { errorDialogDismissal } from './computer-use-error-dialog.js';
import { nativeFrameCommand } from './computer-use-coordinates.js';
import { planModalAction, selectActiveModal, type WindowObservation } from '../../rtcu/modal-stack.js';

type Fields = Record<string, unknown>;
type HostSession = Awaited<ReturnType<ComputerUseHost['bind']>>;
const frameHashes = new WeakMap<object, string>();
export const observedFrameHash = (reply: object) => frameHashes.get(reply);
const withFrameHash = <T extends object>(result: T, frame?: ScreenFrame): T => {
  if (frame) frameHashes.set(result, createHash('sha256').update(frame.pixels).digest('hex'));
  return result;
};
/** The brain side of a bound session (freefall-protocol.v1). Its own execute, if any, is never used. */
export type NativeBrainSession = Omit<HostSession, 'execute'> & { execute?: unknown };

/** One admitted command as the input layer receives it. */
export interface NativeInputCommand {
  cmdId: string;
  line: string;
  verb: string;
  /** The session's run mode. Real backends inject OS input only for execution modes (after SCREEN-LEDGER). */
  mode: string;
  targetApp: string;
  target?: { x: number; y: number; display?: number };
  element?: { table: string; n: number };
}

/** What the input layer reports. `started: false` = it refused before delivering any input (the only failure the
 *  host treats as «nothing applied»); omitted = delivery may have started. */
export interface NativeInputResult { card?: import('../../../apps/desktop/src/computer-use-engine.js').SecurityModuleCard; applied: boolean; started?: boolean; reason?: string }

/** The app's hand engine. A command-line install has no app source and gets one plain sentence instead. */
export type { HelperApplyCommand, NativeHandHelper, SecurityModuleCard, StopVia, TargetBinding, WindowsInputOp, WindowsSessionSnapshot } from '../../../apps/desktop/src/computer-use-engine.js';
export const desktopHand = () => desktopOnly(() => import('../../../apps/desktop/src/computer-use-engine.js'));

/** The only path from Elanous to OS input. Must honor the signal: release held keys and apply nothing after abort. */
export interface NativeInputBackend {
  readonly platform: GateInputBackend['platform'];
  release?(): Promise<string[]>;
  apply(cmd: NativeInputCommand, signal: AbortSignal): Promise<NativeInputResult>;
}

export type ScreenLedgerPhase = 'begin' | 'applied' | 'refused' | 'cancelled' | 'failed' | 'unknown' | 'acknowledged';
export interface ScreenLedgerRow {
  type: 'computer-use.screen';
  phase: ScreenLedgerPhase;
  at: string;
  cmdId: string;
  /** Redacted command line. Never a secret, a frame or a field value. */
  line: string;
  targetApp: string;
  platform: NativeInputBackend['platform'];
  reason?: string;
}
/** RTCU-NATIVE-SCREEN-LEDGER writer. A throw is a ledger fault: the input is not applied. */
export interface ScreenLedgerWriter {
  append(row: ScreenLedgerRow): void | Promise<void>;
}

/** Trusted browser adapter: resolve without input, against the current page. Return null when
 * no unique DOM target implements this exact pixel action. Never supplied by the planner. */
export interface DomLayer {
  resolve(command: Readonly<NativeInputCommand>, signal: AbortSignal): Promise<{
    targetApp: string;
    line: string;
    apply(signal: AbortSignal): Promise<NativeInputResult>;
  } | null>;
}

export interface NativeHostOptions {
  dom?: DomLayer;
  /** Host-provided, fresh native window observation; never taken from the planned command. */
  observeModals?: (signal: AbortSignal) => Promise<readonly WindowObservation[]>;
  /** Optional additional observer can only restrict, never replace, the native observation. */
  additionalObserveModals?: (signal: AbortSignal) => Promise<readonly WindowObservation[]>;
  gateway: ComputerUseHost['gateway'];
  policy: ComputerUseHost['policy'];
  brain: (request: Fields, signal: AbortSignal) => Promise<NativeBrainSession>;
  backend?: NativeInputBackend;
  /** Trusted sub-captain adapter; W83 owns the target-bound WoL/session transport. */
  power?: SubCaptainPowerPort;
  /** Raw Windows input always goes through the desktop permission and execution gates. */
  windows?: Pick<NativeHandDeps, 'spawnWin' | 'winProbe' | 'winPermissions' | 'winBroker' | 'executionParts' | 'record' | 'securityHandoff'>;
  ledger?: ScreenLedgerWriter;
  /** Trusted desktop capture and stop control. The planner cannot supply either. */
  screen?: { ledger: DesktopLedger; capture(signal: AbortSignal): Promise<ScreenFrame> };
  /** Trusted sign-in binding, supplied by the host from world facts; never from a planned command. */
  vault?: {
    targetApp: string;
    accountRef: string;
    inject(accountRef: string, targetApp: string, signal: AbortSignal): Promise<NativeInputResult>;
  };
  supervisor?: ComputerUseHost['supervisor'];
  timeoutSignal?: ComputerUseHost['timeoutSignal'];
  transport?: ComputerUseHost['transport'];
  now?: () => number;
  /** Shared state root for hands controlling the same desktop; never planner supplied. */
  leaseRoot?: string;
  record?: (kind: string, data: Fields) => void;
}

export class NativeHostUnavailable extends Error {}

const record = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const firstWord = (line: string) => (line.trim().split(/\s+/)[0] ?? '').toLowerCase();

export function createNativeComputerUseHost(options: NativeHostOptions): ComputerUseHost {
  const host = createUnleasedHost(options);
  const observe = (kind: string, data: Fields) => {
    debug.log('rtcu.hand-lease', kind, data);
    try { options.record?.(kind, data); } catch { /* Observers cannot change ownership. */ }
  };
  return { ...host, async bind(request, signal, execution) {
    const mode = execution ?? (record(request.data) ? request.data.mode : undefined);
    if (mode !== 'drive' && mode !== 'background') return host.bind(request, signal, execution);
    signal.throwIfAborted();
    const root = options.leaseRoot ?? getElanousConfigDir();
    if (handHold(root).held) throw new NativeHostUnavailable(HAND_HELD);
    mkdirSync(root, { recursive: true });
    // One desktop, even across target apps, host instances and processes. Never steal a live holder on age.
    const lease = await acquireLockAsync(join(root, 'rtcu-hand-session.lock'), {
      maxTries: 1, retryBusyMs: 0, breakDeadHolder: true,
    }).catch(() => {
      observe('hand.lease.refused', { reason: 'screen-hand-busy' });
      throw new NativeHostUnavailable('Screen control is busy. Close the current hand session and retry.');
    });
    let session: HostSession;
    try {
      signal.throwIfAborted();
      session = await host.bind(request, signal, execution);
    } catch (error) { lease.release(); throw error; }
    observe('hand.lease.acquired', { mode });
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
      // Keep ownership until pending input, key release, brain and helper cleanup have all completed.
      await session.close();
      signal.removeEventListener('abort', onAbort);
      lease.release();
      observe('hand.lease.released', { mode });
    })();
    const onAbort = () => { void close().catch(() => {
      observe('hand.lease.cleanup-failed', { reason: 'Restart the hand host before retrying.' });
    }); };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) { await close(); signal.throwIfAborted(); }
    return { ...session, close, async execute(command, run) {
      if (closing || !lease.stillHeld()) throw new NativeHostUnavailable('Screen hand lease is no longer held.');
      return session.execute(command, run);
    } };
  } };
}

function createUnleasedHost(options: NativeHostOptions): ComputerUseHost {
  const { screen, gateway } = options;
  // Linux is a capability probe only. Never advertise it as an execution engine.
  const raw = options.backend?.platform === 'linux' ? undefined : options.backend;
  const now = options.now ?? Date.now;
  return {
    gateway,
    ...(screen && raw && { nativeExecution: true, screenLedger: screen.ledger, inputEngine: { platform: raw.platform } }),
    policy: options.policy,
    ...(options.supervisor && { supervisor: options.supervisor }),
    ...(options.timeoutSignal && { timeoutSignal: options.timeoutSignal }),
    ...(options.transport && { transport: options.transport }),
    async bind(request, signal, execution) {
      const ledger = options.ledger;
      if (execution && !screen?.ledger.canWrite()) throw new NativeHostUnavailable('screen ledger unavailable');
      // Fail closed before the brain binds: no input layer or no screen ledger means no session at all.
      if (!raw || typeof raw.apply !== 'function') throw new NativeHostUnavailable('native input backend missing');
      if (!execution && typeof ledger?.append !== 'function') throw new NativeHostUnavailable('screen ledger missing');
      const policy = loadSupervisorPolicy(options.supervisor?.policyFile);
      const inputVerbs = new Set([...policy.action_verbs, ...policy.scope_verbs]);
      const ackVerbs = new Set(policy.confirm_verbs);
      const mode = execution ?? (record(request.data) && typeof request.data.mode === 'string' ? request.data.mode : '');
      const live = mode === 'drive' || mode === 'background';
      if (execution && screen) signal = AbortSignal.any([signal, screen.ledger.signal]);
      const powerStop = new AbortController();
      const readiness = raw.platform === 'win32' && live && options.power
        ? windowsJobReadiness(options.power, AbortSignal.any([signal, powerStop.signal])) : undefined;
      await readiness?.ready();
      // Before the brain binds: without the human stop there is no session.
      const { registerNativeHandStop } = await desktopOnly(() => import('../../../apps/desktop/src/computer-use-kill-switch.js'));
      const { execute: _brainExecute, ...brain } = await options.brain(request, signal);
      let backend = raw;
      // Preserve the one-use supervisor admission across coordinate mapping. Never trust a wire flag.
      const reviewedInputs = new WeakSet<object>();
      let securityPreflight: import('../../../apps/desktop/src/computer-use-engine.js').GateInputBackend['securityPreflight'];
      let disposeHand: (() => Promise<void>) | undefined;
      if (raw.platform === 'win32') {
        try {
          const { launchNativeHand } = await desktopHand();
          const hand = await launchNativeHand('win32', null, undefined, {
            executionParts: () => ({ ledger: screen?.ledger, supervisor: options.supervisor, inputEngine: raw }),
            record: options.record, ...options.windows, winBackend: raw, consumeReview: command => reviewedInputs.delete(command),
          });
          backend = hand.backend;
          securityPreflight = hand.backend.securityPreflight;
          disposeHand = () => hand.helper.dispose();
        } catch (error) {
          await brain.close();
          throw error;
        }
      }
      const humanStop = new AbortController();
      signal = AbortSignal.any([signal, humanStop.signal]);
      const unregisterStop = registerNativeHandStop(async () => {
        unregisterStop();
        humanStop.abort(new Error('Human stop hotkey'));
        try { holdHandStop(options.leaseRoot ?? getElanousConfigDir(), 'hotkey'); } catch { /* this session has ended all the same */ }
        // Abort first, persist the handoff next, release without waiting for the brain or pending commands.
        try { screen?.ledger.stop('Human stop hotkey'); }
        finally { await backend.release?.(); }
      });
      let closed = false;
      // An outcome the ledger did not record stops the session: every later command is refused without input.
      let stopped = false;
      let vaultAttempted = false;
      const dismissedDialogs = new Set<string>();
      // A click on a chosen tab changes nothing and is fine; the same step again with no change means the screen is not listening.
      let unchangedInARow = 0;
      let lastUnchanged: string | null = null;
      // Set by a confirm step: the next action is one that cannot be taken back.
      let confirmedNext = false;
      const pending = new Set<Promise<unknown>>();
      let frame: ScreenFrame | undefined;
      const write = async (phase: ScreenLedgerPhase, cmdId: string, line: string, reason?: string, verification?: ScreenStepVerification) => {
        if (execution && screen) {
          if (!frame) throw new Error('missing screen frame');
          const row = screen.ledger.append({ frame, line, reason: reason ?? phase, verification,
            result: phase === 'begin' ? 'pending' : phase === 'applied' || phase === 'acknowledged' ? 'done' : 'failed' });
          if (row.result === 'blocked') throw new Error('blocked screen');
          return;
        }
        await ledger!.append({ type: 'computer-use.screen', phase, at: new Date(now()).toISOString(), cmdId,
          line, targetApp: brain.targetApp, platform: backend.platform, ...(reason && { reason }) });
      };
      const reply = (cmdId: string, outcome: ActionOutcome, ok = outcome.status === 'applied') => {
        if (mustStop(outcome)) stopped = true;
        return { cmd_id: cmdId, ok, ...outcome };
      };
      const sessionStopped = () => closed || (!!execution && !screen?.ledger.canWrite());
      const apply = async (cmd: Fields, run: AbortSignal): Promise<Fields> => {
        const cmdId = typeof cmd.cmd_id === 'string' ? cmd.cmd_id : '';
        const raw = typeof cmd.line === 'string' ? cmd.line : '';
        const verb = firstWord(raw);
        const line = execution ? (inputVerbs.has(verb) ? verb : '[supervised action]')
          : redactSecretText(gateway.key ? raw.replaceAll(gateway.key, '[redacted]') : raw);
        // A refusal applies nothing; retrying the same refused command would only be refused again.
        const refuse = async (reason: string) =>
          reply(cmdId, { ...await afterApply(false, () => write('refused', cmdId, line, reason), reason), retry: false });
        run.throwIfAborted();
        if (stopped) return reply(cmdId, { status: 'failed', applied: false, recorded: false, retry: false,
          reason: 'screen ledger failed earlier in this session' });
        // Never resume a previously reviewed input after a power/session change: require a fresh plan.
        try { await readiness?.ready(run, false); }
        catch { stopped = true; return refuse('needs-human:windows-state-changed'); }
        run.throwIfAborted();
        if (live && securityPreflight) {
          const card = await securityPreflight(brain.targetApp, run);
          if (card) {
            const reason = 'needs-human:security-module';
            const outcome = await afterApply(false, async () => {
              if (execution && screen) {
                if (!screen.ledger.handoff) throw Error('Capture-less receipt unavailable');
                screen.ledger.handoff(reason);
              } else await write('refused', cmdId, '[protected input]', reason);
            }, reason);
            debug.log('rtcu.security-module', 'handoff', { recorded: outcome.recorded });
            return { ...reply(cmdId, { ...outcome, retry: false }), card };
          }
        }
        if (execution && screen) {
          if (!screen.ledger.canWrite()) throw new Error('screen ledger stopped');
          frame = await screen.capture(run);
          run.throwIfAborted();
          // Scope loss is a latched live stop, including an app rejected by the desktop allowlist.
          // Persist the handoff and abort the input signal before any command reaches the backend.
          const scope = screen.ledger.redact(frame);
          if (frame.app !== brain.targetApp || scope.blocked) {
            // Window/app allowlist refusals stay visible as a blocked ledger row before the latched stop.
            try { screen.ledger.append({ frame, line, reason: scope.blockedReason ?? 'target changed', result: 'blocked' }); } catch { /* the stop below still latches */ }
            screen.ledger.stop('Screen control stopped: target app is outside the permitted scope');
            throw new Error('target outside permitted scope');
          }
        }
        if (closed) return refuse('session closed');
        if (!cmdId || !raw.trim() || /[\r\n]/.test(raw)) return refuse('invalid command');
        // A confirm step approves the next action; it is recorded, never sent as input.
        if (ackVerbs.has(verb)) {
          const ack = await afterApply(false, () => write('acknowledged', cmdId, line));
          confirmedNext = true;
          return reply(cmdId, { ...ack, retry: false }, ack.recorded);
        }
        const cannotTakeBack = confirmedNext;
        confirmedNext = false;
        // Second fence behind the supervisor: a verb off the policy allowlist never reaches the input layer.
        if (!inputVerbs.has(verb)) return refuse('verb not on the policy allowlist');
        if (execution && screen && frame) {
          const captured = frame;
          const { helperCommand } = await desktopHand();
          const parsed = helperCommand({ cmdId, line: raw, verb, mode, targetApp: brain.targetApp,
            ...(record(cmd.target) && { target: cmd.target as NativeInputCommand['target'] }),
            ...(record(cmd.element) && { element: cmd.element as NativeInputCommand['element'] }) });
          // Resolve the same pointer syntax as the native helper. Unresolved elements cannot bypass scope.
          const point = typeof parsed !== 'string' && 'x' in parsed && 'y' in parsed
            ? { x: parsed.x!, y: parsed.y! } : undefined;
          // A drag delivers input at both ends. The destination must pass the same live scope fence.
          const destination = typeof parsed !== 'string' && parsed.verb === 'drag'
            ? { x: parsed.x2!, y: parsed.y2! } : undefined;
          const startScope = screen.ledger.redact(frame, point);
          const denied = startScope.blocked || !destination ? startScope : screen.ledger.redact(frame, destination);
          if (denied.blocked || frame.app !== brain.targetApp || (cmd.element && !point)) {
            const reason = denied.blockedReason ?? (frame.app !== brain.targetApp ? 'target changed' : 'click target unresolved');
            stopped = true;
            const outcome = await afterApply(false, () => screen.ledger.append({ frame: captured, line, reason, result: 'blocked' }), reason);
            screen.ledger.stop(reason);
            return reply(cmdId, { ...outcome, retry: false });
          }
        }
        // The same fresh observation fences ordinary input, vault injection and recovery clicks.
        const windowRefusal = async (input: NativeInputCommand): Promise<string | undefined> => {
          for (const observe of [options.observeModals, options.additionalObserveModals]) {
            if (!observe) continue;
            let windows: readonly WindowObservation[];
            try { windows = await observe(run); }
            catch { return 'The window list could not be read.'; }
            run.throwIfAborted();
            if (!Array.isArray(windows) || !windows.length || windows.some(window => !window)) return 'Screen observation is incomplete.';
            const targets = windows.filter(window => window?.approvedTarget === true);
            if (targets.length > 1 || windows.some(window => !window || window.approvedApp !== brain.targetApp)) return 'Unexpected screen.';
            let relevant = windows;
            if (targets.length === 1) {
              const target = targets[0]!;
              const validBounds = (w: WindowObservation) => Array.isArray(w.bounds) && w.bounds.length === 4 &&
                w.bounds.every(Number.isFinite) && w.bounds[2] > 0 && w.bounds[3] > 0;
              if (!validBounds(target) || !Number.isFinite(target.z)) return 'Screen observation is incomplete.';
              const [x, y, width, height] = target.bounds;
              relevant = windows.filter(w => {
                if (w === target) return false;
                if (!Number.isFinite(w.z)) return true;
                if (w.app === brain.targetApp && w.modal === true) return true;
                if (w.z < target.z) return false;
                if (!validBounds(w)) return true;
                const [a, b, c, d] = w.bounds;
                return a < x + width && x < a + c && b < y + height && y < b + d;
              });
              if (!relevant.length) continue;
              if (relevant.some(w => w.app !== brain.targetApp)) return 'Unexpected screen.';
            }
            const selection = selectActiveModal(relevant);
            if (selection.kind === 'dry-run') return selection.reason;
            const mapped = nativeFrameCommand(input, frame);
            if (typeof mapped === 'string') return mapped;
            const parts = mapped.line.trim().split(/\s+/);
            const numbers = parts.slice(1).filter(part => /^-?\d+(?:\.\d+)?$/.test(part)).map(Number);
            const point = mapped.target ?? (numbers.length >= 2 ? { x: numbers[0]!, y: numbers[1]! } : undefined);
            if (!point || mapped.element || !['click', 'double_click', 'right_click'].includes(input.verb))
              return 'Action target cannot be checked against the top modal.';
            const plan = planModalAction(selection, point);
            if (plan.mode === 'dry-run') return plan.reason;
          }
        };
        // Credential screens never reach the screen hand. Only an explicitly bound vault can sign in.
        const redacted = execution && frame ? screen!.ledger.redact(frame) : undefined;
        const credential = redacted?.masked.some(area =>
          area.reason === 'password' || area.reason === 'secret-name' || area.reason === 'vault');
        if (redacted?.blocked) return refuse('app outside the allow list');
        if (credential) {
          const vault = options.vault;
          if (!screenLedgerPolicy.typeVerbs.includes(verb) || !vault?.accountRef.trim()
            || vault.targetApp !== brain.targetApp || vaultAttempted) {
            stopped = true;
            return refuse('Credential screen: use the bound vault sign-in path.');
          }
          const windowReason = await windowRefusal({ cmdId, line: raw, verb, mode, targetApp: brain.targetApp });
          if (windowReason) return refuse(windowReason);
          const vaultLine = 'vault sign-in';
          const begun = await afterApply(false, () => write('begin', cmdId, vaultLine));
          if (!begun.recorded) return reply(cmdId, begun);
          run.throwIfAborted();
          if (sessionStopped()) {
            stopped = true;
            const reason = closed ? 'session closed' : 'screen ledger stopped';
            const outcome = await afterApply(false, () => write('failed', cmdId, vaultLine, reason), reason);
            return reply(cmdId, { ...outcome, retry: false });
          }
          vaultAttempted = true;
          let result: NativeInputResult | undefined;
          try { result = await vault.inject(vault.accountRef, brain.targetApp, run); } catch { /* unknown delivery */ }
          const outcome = await afterAttempt({ started: result?.started !== false,
            ok: result?.applied === true ? true : result ? false : 'unknown' },
          () => write(result?.applied ? 'applied' : 'failed', cmdId, vaultLine), result?.applied ? undefined : 'Vault sign-in requires attention.');
          // Never retry a credential handoff, even when the vault refused before injection.
          if (result?.applied !== true) stopped = true;
          return reply(cmdId, { ...outcome, retry: false });
        }
        if (execution && frame && screen) {
          const dialog = errorDialogDismissal(frame, options.supervisor?.policyFile);
          if (dialog.kind !== 'none') {
            if (dialog.kind === 'blocked' || !inputVerbs.has('click') || dismissedDialogs.has(dialog.title)) {
              stopped = true;
              return refuse('needs-human:dialog');
            }
            const windowReason = await windowRefusal({ cmdId, line: `click ${dialog.x} ${dialog.y}`, verb: 'click',
              mode, targetApp: brain.targetApp, target: { x: dialog.x, y: dialog.y } });
            if (windowReason) return refuse(windowReason);
            const recovery = 'Dismiss expected error dialog';
            const begun = await afterApply(false, () => write('begin', cmdId, recovery));
            if (!begun.recorded) return reply(cmdId, begun);
            run.throwIfAborted();
            if (sessionStopped()) throw new Error('session stopped');
            let result: NativeInputResult | undefined;
            try {
              const recoveryInput: NativeInputCommand = { cmdId, line: `click ${dialog.x} ${dialog.y}`, verb: 'click',
                mode, targetApp: brain.targetApp, target: { x: dialog.x, y: dialog.y } };
              if (live && backend.platform === 'win32') reviewedInputs.add(recoveryInput);
              result = await backend.apply(recoveryInput, run);
            } catch { /* Delivery may have started; record uncertainty and never retry. */ }
            const outcome = await afterAttempt({ started: result?.started !== false,
              ok: result?.applied === true ? true : result ? false : 'unknown' },
            () => write(result?.applied ? 'applied' : 'unknown', cmdId, recovery,
              result?.applied ? 'Expected dialog dismissed. Re-observe before continuing.' : 'Dialog recovery requires attention.'));
            if (outcome.status === 'applied' && outcome.recorded) {
              dismissedDialogs.add(dialog.title);
              return { ...reply(cmdId, { ...outcome, retry: false }, false), reobserve: true };
            }
            stopped = true;
            return reply(cmdId, { ...outcome, retry: false }, false);
          }
        }
        const input: NativeInputCommand = { cmdId, line: raw, verb, mode, targetApp: brain.targetApp,
          ...(record(cmd.target) && { target: cmd.target as NativeInputCommand['target'] }),
          ...(record(cmd.element) && { element: cmd.element as NativeInputCommand['element'] }) };
        const windowReason = await windowRefusal(input);
        if (windowReason) return refuse(windowReason);
        // Layer-up is decided after supervisor admission and scope checks, before either delivery.
        // Only a coordinate click is interchangeable here; typing and semantic actions retain their path.
        const dom = live && /^click\s+\d+\s+\d+$/u.test(raw.trim()) && options.dom
          ? await options.dom.resolve(structuredClone(input), run) : null;
        run.throwIfAborted();
        if (dom && (dom.targetApp !== brain.targetApp || dom.line !== raw))
          return refuse('DOM target does not match the supervised action');
        const reason = dom ? 'Pixel → DOM: a unique DOM target matches the supervised action in the bound app' : undefined;
        // No reason/begin row, no input. Resolution faults fail closed; they never silently retry pixels.
        const begun = await afterApply(false, () => write('begin', cmdId, line, reason), 'screen ledger failed before input');
        if (!begun.recorded) return reply(cmdId, begun);
        run.throwIfAborted();
        if (sessionStopped()) throw new Error('session stopped');
        // Geometry comes from the trusted capture, never from planner-supplied command fields.
        const mapped = nativeFrameCommand(input, frame);
        if (typeof mapped === 'string') return refuse(mapped);
        // Freeze the pre-action evidence: capture backends may reuse their pixel buffer.
        const before = execution && screen && frame && screenLedgerPolicy.verifyVerbs.includes(verb)
          ? structuredClone(screen.ledger.redact(frame)) : undefined;
        let result: NativeInputResult | undefined;
        let threw = false;
        try {
          if (live && !dom && backend.platform === 'win32') reviewedInputs.add(mapped);
          result = dom ? await dom.apply(run) : await backend.apply(mapped, run);
        } catch {
          threw = true;
        }
        // Delivery started once the backend was called, unless it says it refused before sending any input.
        const started = threw || result?.started !== false;
        if (result?.applied === true) {
          // The input is on the screen now. A ledger fault after this point stays «applied» (applied-unrecorded ·
          // retry false) so the caller never repeats it, and the session stops.
          // A drag that was stopped on the way is not a success, whatever the screen shows.
          if (before && screen) {
            let verification = unavailableScreenStep();
            try {
              for (let attempt = 0; attempt <= screenLedgerPolicy.verifyRetryCount; attempt++) {
                // A slow app draws a little later than the key: look again after a short pause.
                if (attempt) await delay(screenLedgerPolicy.verifyRetryIntervalMs, undefined, { signal: run });
                const after = await screen.capture(run);
                run.throwIfAborted();
                verification = verifyScreenStep(before, screen.ledger.redact(after));
                frame = after;
                if (verification.status !== 'unchanged') break;
              }
            } catch { verification = unavailableScreenStep(); /* Delivered input remains non-retryable. */ }
            unchangedInARow = verification.status === 'unchanged' ? unchangedInARow + 1 : 0;
            const changed = verification.status === 'changed';
            // Two different clicks can both leave the screen as it is (an open tab, a focused field). The same step
            // twice, or three silent steps of any kind, means nobody is answering.
            const again = lastUnchanged === raw; // `raw` stays in memory; the ledger keeps only the verb
            lastUnchanged = verification.status === 'unchanged' ? raw : null;
            const verified = changed || (verification.status === 'unchanged' && !again && unchangedInARow < 3 && !cannotTakeBack);
            const reason = changed ? 'Screen response verified' : verified ? 'The screen did not change; the same step again with no change stops the run'
              : 'Screen response unverified; inspect the screen before continuing';
            const outcome = await afterApply(true,
              () => write(verified ? 'applied' : 'unknown', cmdId, line, reason, verification), reason);
            debug.log('rtcu.screen-step', 'verification', { cmdId, ...verification });
            if (!verified) { stopped = true; screen.ledger.stop(reason); }
            return withFrameHash({ ...reply(cmdId, outcome, verified && outcome.recorded && !(verb === 'drag' && run.aborted)), verification }, frame);
          }
          const outcome = await afterAttempt({ started, ok: true }, () => write('applied', cmdId, line));
          return withFrameHash(reply(cmdId, outcome, outcome.status === 'applied' && !(verb === 'drag' && run.aborted)), frame);
        }
        if (run.aborted) {
          // Nothing delivered → cancelled. Delivery started → part of it may be on the screen: applied-unknown.
          reply(cmdId, started
            ? await afterAttempt({ started, ok: 'unknown' }, () => write('unknown', cmdId, line, 'aborted during input'),
              'aborted during input')
            : await cancelled(() => write('cancelled', cmdId, line, 'aborted')));
          throw run.reason;
        }
        const failureReason = threw ? 'backend error' : result?.reason ?? 'not applied';
        // A failure after delivery started is applied-unknown (never retried · session stops); before it, not-applied.
        return { ...reply(cmdId, await afterAttempt({ started, ok: threw ? 'unknown' : false },
          () => write(started ? 'unknown' : 'failed', cmdId, line, failureReason), failureReason)),
          ...(result?.card && { card: result.card }) };
      };
      return {
        ...brain,
        async commands(taskId) {
          if (closed || stopped) throw new Error('session stopped');
          try { await readiness?.ready(signal); }
          catch (error) { stopped = true; throw error; }
          signal.throwIfAborted();
          if (closed || stopped || (execution && !screen?.ledger.canWrite())) throw new Error('session stopped');
          return brain.commands(taskId);
        },
        async execute(cmd, run) {
          if (!record(cmd)) throw new Error('invalid command');
          const reviewed = live ? consumeDelivery(cmd, brain.targetApp, mode, run) : cmd;
          if (!reviewed || pending.size || (!live && backend.platform !== 'synthetic'))
            return { ok: false, status: 'failed', applied: false, recorded: false, retry: false, reason: 'no supervised delivery' };
          run = AbortSignal.any([signal, run, ...(execution && screen ? [screen.ledger.signal] : [])]);
          const job = apply(reviewed, run).catch(error => {
            if (run.aborted) throw error;
            const cmdId = typeof cmd.cmd_id === 'string' ? cmd.cmd_id : '';
            return reply(cmdId, { status: 'failed', applied: false, recorded: false, retry: false, reason: 'host fault' });
          });
          pending.add(job);
          try { return await job; } finally { pending.delete(job); }
        },
        async close() {
          closed = true;
          powerStop.abort(new Error('Session closed'));
          unregisterStop();
          await Promise.allSettled([...pending]);
          try { await backend.release?.(); } finally {
            try { await brain.close(); } finally { await disposeHand?.(); }
          }
        },
      };
    },
  };
}
