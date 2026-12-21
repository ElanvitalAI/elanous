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
import type { ScreenFrame, ScreenLedgerWriter as DesktopLedger } from '../../../apps/desktop/src/computer-use-ledger.js';
import type { NativeHandDeps } from '../../../apps/desktop/src/computer-use-engine.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { ComputerUseHost } from './computer-use.js';
import { afterApply, afterAttempt, cancelled, mustStop, type ActionOutcome } from './computer-use-action-outcome.js';
import { consumeDelivery, loadSupervisorPolicy } from './computer-use-supervisor.js';

type Fields = Record<string, unknown>;
type HostSession = Awaited<ReturnType<ComputerUseHost['bind']>>;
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
export interface NativeInputResult { applied: boolean; started?: boolean; reason?: string }

/** The only path from Elanous to OS input. Must honor the signal: release held keys and apply nothing after abort. */
export interface NativeInputBackend {
  readonly platform: 'win32' | 'darwin' | 'synthetic';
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

export interface NativeHostOptions {
  gateway: ComputerUseHost['gateway'];
  policy: ComputerUseHost['policy'];
  brain: (request: Fields, signal: AbortSignal) => Promise<NativeBrainSession>;
  backend?: NativeInputBackend;
  /** Raw Windows input always goes through the desktop permission and execution gates. */
  windows?: Pick<NativeHandDeps, 'spawnWin' | 'winPermissions' | 'executionParts' | 'record'>;
  ledger?: ScreenLedgerWriter;
  /** Trusted desktop capture and stop control. The planner cannot supply either. */
  screen?: { ledger: DesktopLedger; capture(signal: AbortSignal): Promise<ScreenFrame> };
  supervisor?: ComputerUseHost['supervisor'];
  timeoutSignal?: ComputerUseHost['timeoutSignal'];
  transport?: ComputerUseHost['transport'];
  now?: () => number;
}

export class NativeHostUnavailable extends Error {}

const record = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const firstWord = (line: string) => (line.trim().split(/\s+/)[0] ?? '').toLowerCase();

export function createNativeComputerUseHost(options: NativeHostOptions): ComputerUseHost {
  const { backend: raw, screen, gateway } = options;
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
      const { execute: _brainExecute, ...brain } = await options.brain(request, signal);
      let backend = raw;
      let disposeHand: (() => Promise<void>) | undefined;
      if (raw.platform === 'win32') {
        try {
          const { launchNativeHand } = await import('../../../apps/desktop/src/computer-use-engine.js');
          const hand = await launchNativeHand('win32', null, undefined, {
            executionParts: () => ({ ledger: screen?.ledger, supervisor: options.supervisor, inputEngine: raw }),
            ...options.windows, winBackend: raw,
          });
          backend = hand.backend;
          disposeHand = () => hand.helper.dispose();
        } catch (error) {
          await brain.close();
          throw error;
        }
      }
      let closed = false;
      // An outcome the ledger did not record stops the session: every later command is refused without input.
      let stopped = false;
      const pending = new Set<Promise<unknown>>();
      let frame: ScreenFrame | undefined;
      const write = async (phase: ScreenLedgerPhase, cmdId: string, line: string, reason?: string) => {
        if (execution && screen) {
          if (!frame) throw new Error('missing screen frame');
          const row = screen.ledger.append({ frame, line, reason: phase,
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
        if (execution && screen) {
          if (!screen.ledger.canWrite()) throw new Error('screen ledger stopped');
          frame = await screen.capture(run);
          run.throwIfAborted();
          // Scope loss is a latched live stop, including an app rejected by the desktop allowlist.
          // Persist the handoff and abort the input signal before any command reaches the backend.
          const scope = screen.ledger.redact(frame);
          if (frame.app !== brain.targetApp || scope.blocked) {
            screen.ledger.stop('Screen control stopped: target app is outside the permitted scope');
            throw new Error('target outside permitted scope');
          }
        }
        if (closed) return refuse('session closed');
        if (!cmdId || !raw.trim() || /[\r\n]/.test(raw)) return refuse('invalid command');
        // A confirm step approves the next action; it is recorded, never sent as input.
        if (ackVerbs.has(verb)) {
          const ack = await afterApply(false, () => write('acknowledged', cmdId, line));
          return reply(cmdId, { ...ack, retry: false }, ack.recorded);
        }
        // Second fence behind the supervisor: a verb off the policy allowlist never reaches the input layer.
        if (!inputVerbs.has(verb)) return refuse('verb not on the policy allowlist');
        // No begin row, no input: a ledger that cannot record the attempt fails closed before anything is applied.
        const begun = await afterApply(false, () => write('begin', cmdId, line), 'screen ledger failed before input');
        if (!begun.recorded) return reply(cmdId, begun);
        run.throwIfAborted();
        if (closed || (execution && !screen?.ledger.canWrite())) throw new Error('session stopped');
        const input: NativeInputCommand = { cmdId, line: raw, verb, mode, targetApp: brain.targetApp,
          ...(record(cmd.target) && { target: cmd.target as NativeInputCommand['target'] }),
          ...(record(cmd.element) && { element: cmd.element as NativeInputCommand['element'] }) };
        let result: NativeInputResult | undefined;
        let threw = false;
        try {
          result = await backend.apply(input, run);
        } catch {
          threw = true;
        }
        // Delivery started once the backend was called, unless it says it refused before sending any input.
        const started = threw || result?.started !== false;
        if (result?.applied === true) {
          // The input is on the screen now. A ledger fault after this point stays «applied» (applied-unrecorded ·
          // retry false) so the caller never repeats it, and the session stops.
          return reply(cmdId, await afterAttempt({ started, ok: true }, () => write('applied', cmdId, line)));
        }
        if (run.aborted) {
          // Nothing delivered → cancelled. Delivery started → part of it may be on the screen: applied-unknown.
          reply(cmdId, started
            ? await afterAttempt({ started, ok: 'unknown' }, () => write('unknown', cmdId, line, 'aborted during input'),
              'aborted during input')
            : await cancelled(() => write('cancelled', cmdId, line, 'aborted')));
          throw run.reason;
        }
        const reason = threw ? 'backend error' : result?.reason ?? 'not applied';
        // A failure after delivery started is applied-unknown (never retried · session stops); before it, not-applied.
        return reply(cmdId, await afterAttempt({ started, ok: threw ? 'unknown' : false },
          () => write(started ? 'unknown' : 'failed', cmdId, line, reason), reason));
      };
      return {
        ...brain,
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
          await Promise.allSettled([...pending]);
          try { await backend.release?.(); } finally {
            try { await brain.close(); } finally { await disposeHand?.(); }
          }
        },
      };
    },
  };
}
