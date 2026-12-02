// SEAT-SELF-EXIT-TOOL (0.4.6 P1) — Bun IPC hop between the Next TUI REPL child and the parent TUI
// where `setSeatStopHandler` is registered (mirrors `src/tui-client/next-wakeup.ts`).
import { randomUUID } from 'node:crypto';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import {
  SEAT_SELF_EXIT_TOOL_NAME,
  buildSeatSelfExitTool,
  dispatchSeatSelfExit,
  type SeatSelfExitDeps,
  type SeatSelfExitResult,
} from '../skills/tools/seat-self-exit-tool.js';
import { WAKEUP_ANSWER_CAP_MS } from './next-wakeup.js';

export const NEXT_TUI_SELF_EXIT_IPC_ENV = 'ELANOUS_NEXT_TUI_SELF_EXIT_IPC';
const CALL_TYPE = 'elanous.self-exit.call';
const RESULT_TYPE = 'elanous.self-exit.result';

export interface SelfExitCallMessage {
  readonly type: typeof CALL_TYPE;
  readonly callId: string;
  readonly args: Record<string, unknown>;
}

export interface SelfExitResultMessage {
  readonly type: typeof RESULT_TYPE;
  readonly callId: string;
  readonly result: SeatSelfExitResult;
}

export function isSelfExitCallMessage(message: unknown): message is SelfExitCallMessage {
  const m = message as Partial<SelfExitCallMessage> | null;
  return Boolean(m && m.type === CALL_TYPE && typeof m.callId === 'string' && m.args && typeof m.args === 'object');
}

function isSelfExitResultMessage(message: unknown): message is SelfExitResultMessage {
  const m = message as Partial<SelfExitResultMessage> | null;
  return Boolean(m && m.type === RESULT_TYPE && typeof m.callId === 'string' && m.result && typeof m.result === 'object');
}

/** Parent TUI side: execute `dispatchSeatSelfExit` in the process holding `setSeatStopHandler`. */
export async function answerSelfExitCall(
  message: SelfExitCallMessage,
  deps: SeatSelfExitDeps = {},
): Promise<SelfExitResultMessage> {
  try {
    const result = await dispatchSeatSelfExit(message.args, deps);
    return { type: RESULT_TYPE, callId: message.callId, result };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return {
      type: RESULT_TYPE,
      callId: message.callId,
      result: { ok: false, code: 'failed', error: text, output: `SeatSelfExit failed: ${text}` },
    };
  }
}

/** Parent TUI IPC branch: always replies once; send failures after child exit are ignored. */
export function replyToSelfExitCall(
  message: SelfExitCallMessage,
  send: (reply: SelfExitResultMessage) => unknown,
  deps: SeatSelfExitDeps = {},
): Promise<void> {
  return answerSelfExitCall(message, deps).then((reply) => {
    try { send(reply); } catch { /* child exited before reply */ }
  });
}

export interface SelfExitIpcProcess {
  send?: (message: unknown) => unknown;
  on: (event: 'message', listener: (message: unknown) => void) => unknown;
  off: (event: 'message', listener: (message: unknown) => void) => unknown;
}

/** Child REPL side: forwards `SeatSelfExit` calls over Bun IPC to the parent Next TUI. */
export function createReplSelfExitTool(
  proc: SelfExitIpcProcess,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = WAKEUP_ANSWER_CAP_MS,
): { readonly spec: LLMToolSpec; readonly dispatch: (args: Record<string, unknown>) => Promise<string> } | null {
  if (env.ELANOUS_HARNESS_ROLE?.trim() || env[NEXT_TUI_SELF_EXIT_IPC_ENV] !== '1' || typeof proc.send !== 'function') {
    return null;
  }
  const spec = buildSeatSelfExitTool();
  return {
    spec,
    dispatch: (args) => new Promise<string>((resolveResult) => {
      const callId = randomUUID();
      let settled = false;
      const onMessage = (message: unknown): void => {
        if (!isSelfExitResultMessage(message) || message.callId !== callId) return;
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        proc.off('message', onMessage);
        resolveResult(message.result.output);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        proc.off('message', onMessage);
        resolveResult(`${SEAT_SELF_EXIT_TOOL_NAME} timed out after ${timeoutMs}ms waiting for parent TUI seat-stop door`);
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      proc.on('message', onMessage);
      try {
        proc.send!({ type: CALL_TYPE, callId, args } satisfies SelfExitCallMessage);
      } catch (error) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          proc.off('message', onMessage);
          resolveResult(`${SEAT_SELF_EXIT_TOOL_NAME} IPC send failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }),
  };
}
