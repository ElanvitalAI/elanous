/** CHAT-ANSWER-STARTS-EARLY (OP 12-30) — before each chat answer a small request decides whether the question needs outside facts; the person
 *  waited for it (about 4 s) and only then the answer began. The ordinary turn now begins together with that request and is held back:
 *  nothing it says is shown and no tool it asks for runs until the decision is there. «No look outside» → what is there is shown at once and it
 *  goes on. «Look outside» → it is stopped; nothing of it is shown or kept, only what it used is counted. */
import policy from '../../graphs/policies/chat-early-answer.yaml';
import { debug } from '../debug/log.js';
import { billingRouteForProvider, type StreamWithToolsHandlers } from '../llm.js';
import type { CoreTurnCallbacks, CoreTurnContext, CoreTurnResult } from './types.js';

export const earlyAnswerOn = (): boolean => policy.enabled === true;

/** May a request on this road be thrown away? Only on the roads the policy names, and only while a subscription or an own machine pays for it now:
 *  Codex past its limit goes on with credits. Every other road, and one nobody knows, is paid word by word. */
export function flatRoad(road: string, model: string, billing: (provider: string, model: string) => string = billingRouteForProvider): boolean {
  return (policy.flat_roads as readonly string[]).includes(road) && ['subscription', 'local'].includes(billing(road, model));
}

type Stream = typeof import('../llm.js').streamLLMWithTools;

export interface EarlyAnswer {
  /** The decision allows it: show what is there. false = it had already failed, so the turn answers the usual way. */
  show(): boolean;
  putAway(reason: string): void;
  /** The held turn's own result once it is shown. */
  shown(): Promise<CoreTurnResult> | undefined;
}

export function beginEarlyAnswer(ctx: CoreTurnContext, stream: Stream, run: (held: CoreTurnContext, stream: Stream) => Promise<CoreTurnResult>,
  now: () => number = Date.now, flat: typeof flatRoad = flatRoad): EarlyAnswer {
  const startedAt = now(), controller = new AbortController();
  let state: 'held' | 'shown' | 'away' = 'held', failed = false, chars = 0, waitingTool: string | undefined;
  let waiting: { name: string; call: () => void }[] = [];
  let decide = (): void => {};
  const decided = new Promise<void>(resolve => { decide = resolve; });
  const note = (event: string, extra: Record<string, unknown> = {}): void => debug.log('research.turn', event, {
    sessionId: ctx.sessionId, heldMs: now() - startedAt, outputChars: chars, ...(waitingTool ? { waitingTool } : {}), ...extra });
  const putAway = (reason: string): void => {
    if (state !== 'held') return;
    state = 'away';
    controller.abort(new Error(`Early answer put away: ${reason}`));
    const counted = waiting.filter(row => row.name === 'onUsage');
    waiting = [];
    // Only the cost remains. A request cut off before its end has no count from the provider: `llm.usage` keeps it as unmeasured.
    for (const row of counted) row.call();
    note('early-answer-put-away', { reason, usageRows: counted.length });
    decide();
  };
  const stop = (): void => { if (state === 'held') putAway('turn stopped'); else controller.abort(ctx.signal.reason); };
  if (ctx.signal.aborted) stop(); else ctx.signal.addEventListener('abort', stop, { once: true });
  const allowed = async (what: string): Promise<void> => {
    if (state === 'held') { waitingTool ??= what; await decided; }
    if (state !== 'shown') throw new Error('The early answer was put away before this ran');
  };
  const callbacks = ctx.callbacks && new Proxy(ctx.callbacks, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): void => {
        if (state === 'away') return;
        if (name === 'onText' && typeof args[0] === 'string') chars += args[0].length;
        const call = (): void => { Reflect.apply(value, target, args); };
        if (state === 'shown') call(); else waiting.push({ name: String(name), call });
      };
    },
  }) as CoreTurnCallbacks | undefined;
  const held: CoreTurnContext = {
    ...ctx,
    signal: controller.signal,
    ...(callbacks ? { callbacks } : {}),
    dispatchTool: async (name, args, call) => { await allowed(name); return ctx.dispatchTool(name, args, call); },
    ...(ctx.formInFront ? { formInFront: async () => { await allowed('form in front'); return ctx.formInFront!(); } } : {}),
  };
  // What the person says meanwhile stays for the turn that will be shown.
  const heldStream: Stream = (messages, handlers: StreamWithToolsHandlers, opts) => stream(messages, handlers, {
    ...opts,
    ...(opts?.drainPendingUserInput ? { drainPendingUserInput: () => state === 'shown' ? opts.drainPendingUserInput!() : [] } : {}),
    beforeRequest: (road, model) => {
      opts?.beforeRequest?.(road, model);
      if (state !== 'held' || flat(road, model)) return;
      putAway(`paid road: ${road}`);
      throw new Error('The early answer does not begin on a road that is paid word by word');
    },
  });
  const result = run(held, heldStream).finally(() => ctx.signal.removeEventListener('abort', stop));
  result.then(done => { failed = done.stopReason === 'error' || done.stopReason === 'auth_rejected'; }, () => { failed = true; });
  note('early-answer-started');
  return {
    show() {
      if (state !== 'held') return state === 'shown';
      if (failed) { putAway('failed'); return false; }
      state = 'shown';
      note('early-answer-shown');
      const ready = waiting;
      waiting = [];
      for (const row of ready) { try { row.call(); } catch { /* a renderer's error does not end the answer */ } }
      decide();
      return true;
    },
    putAway,
    shown: () => state === 'shown' ? result : undefined,
  };
}

