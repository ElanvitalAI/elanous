import type { MsgLedgerDeps } from '../skills/tools/ops-ledger.js';
import type { MsgAskDeps } from '../skills/tools/msg-ask.js';

const MESSAGE_TOOL_NAMES = new Set(['MsgList', 'MsgPost', 'MsgAsk', 'MsgAck']);

/** The next TUI REPL can dispatch only its durable message tools directly.
 * Other native runtimes keep the REPL's existing unavailable boundary. */
export function isReplMessageTool(name: string): boolean {
  return MESSAGE_TOOL_NAMES.has(name);
}

/** REPL tool name → the ledger runtime id the HQ door runs (src/tool-runtime/ops-ledger-runtimes.ts). */
const HQ_RUNTIME_OF: Readonly<Record<string, 'msg_list' | 'msg_post' | 'msg_ask' | 'msg_ack'>> = { MsgList: 'msg_list', MsgPost: 'msg_post', MsgAsk: 'msg_ask', MsgAck: 'msg_ack' };

export interface ReplHqDeps {
  /** The remote hand's wrapper or null (default remoteHandHqEln over process.env). */
  readonly hqEln?: () => string | null;
  /** One forwarded call (default hq-ledger callHqTool). */
  readonly call?: (hqEln: string, runtimeId: string, args: unknown, signal?: AbortSignal) => Promise<unknown>;
  /** Where an unreachable post/ack waits (default the TUI's HQ mail client · none = the refusal is the answer). */
  readonly queue?: () => { queueTool(tool: 'msg_post' | 'msg_ack', args: Record<string, unknown>): number } | null;
}

/**
 * REMOTE-SEAT-MAIL-HQ — 12-03 gcp3: this REPL door ran MsgPost/MsgAck on the REMOTE host's ledger (UX→TC #176 · HAND-33→COS ✋ #175
 * stayed there) while the registry runtimes were HQ-backed: the fallback bypassed them. A remote hand's mail tools run on HQ here
 * too; HQ unreachable → a post/ack waits in the TUI's outbox (banner · replay) — never this host's ledger.
 */
async function viaHq(name: string, args: Record<string, unknown>, deps: ReplHqDeps, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
  const hq = (deps.hqEln ?? (() => (require('../kit/remote-hand/hq-ledger.js') as typeof import('../kit/remote-hand/hq-ledger.js')).remoteHandHqEln()))();
  if (!hq) return null;
  const runtimeId = HQ_RUNTIME_OF[name]!;
  const call = deps.call ?? ((h: string, id: string, a: unknown, s?: AbortSignal) =>
    (require('../kit/remote-hand/hq-ledger.js') as typeof import('../kit/remote-hand/hq-ledger.js')).callHqTool(h, id, a, { surface: 'tui', ...(s ? { signal: s } : {}) }));
  try {
    return await call(hq, runtimeId, args, signal) as Record<string, unknown>;
  } catch (error) {
    const unreachable = error instanceof Error && error.name === 'HqLedgerUnreachable';
    if (!unreachable || (runtimeId !== 'msg_post' && runtimeId !== 'msg_ack')) throw error;
    const client = (deps.queue ?? (() => (require('../kit/remote-hand/hq-mail-client.js') as typeof import('../kit/remote-hand/hq-mail-client.js')).activeHqMailClient()))();
    if (!client) throw error;
    const queued = client.queueTool(runtimeId, args);
    return { queued: true, outbox: queued, note: `HQ unreachable — ${name} queued (outbox ${queued}); it replays to HQ when HQ answers again. Nothing was written to this host's ledger.` };
  }
}

export async function dispatchReplMessageTool(
  name: string,
  args: Record<string, unknown>,
  deps: { ledger?: MsgLedgerDeps; ask?: MsgAskDeps; signal?: AbortSignal; hq?: ReplHqDeps } = {},
): Promise<Record<string, unknown>> {
  if (!isReplMessageTool(name)) throw new Error(`not a REPL message tool: ${name}`);
  // An injected ledger (tests · sims) is a local ledger by construction — only the live path consults the wrapper mark.
  if (!deps.ledger) {
    const remote = await viaHq(name, args, deps.hq ?? {}, deps.signal);
    if (remote !== null) return remote;
  }
  const { observeLedgerCall } = await import('../skills/tools/ops-ledger.js');
  if (name === 'MsgAsk') {
    const { dispatchMsgAsk } = await import('../skills/tools/msg-ask.js');
    return observeLedgerCall(name, args,
      () => dispatchMsgAsk(args, { ...deps.ask, signal: deps.signal ?? deps.ask?.signal }),
      (a, r) => ({ from: a.from, to: a.to, ...(r ? { id: r.question.id, replied: r.reply !== null } : {}) }));
  }
  const { dispatchMsgList, dispatchMsgPost, dispatchMsgAck } = await import('../skills/tools/ops-ledger.js');
  if (name === 'MsgList') return observeLedgerCall(name, args, () => dispatchMsgList(args, deps.ledger),
    (a, r) => ({ to: a.to, ...(r ? { count: r.count, total: r.total, hasMore: r.hasMore, after: r.after } : {}) }));
  if (name === 'MsgPost') return observeLedgerCall(name, args, () => dispatchMsgPost(args, deps.ledger),
    (a, r) => ({ from: a.from, to: a.to, ...(r ? (r.message ? { id: r.message.id } : { diverted: r.diverted }) : {}) }));
  return observeLedgerCall(name, args, () => dispatchMsgAck(args, deps.ledger),
    (a, r) => ({ to: a.to, id: a.id, ...(r ? { cursor: r.cursor } : {}) }));
}
