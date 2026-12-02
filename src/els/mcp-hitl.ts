import type { ConfirmChannel, ConfirmOpts } from '../hitl/confirm.js';
import { DEFAULT_TIMEOUT_MS, requestConfirmation } from '../hitl/confirm.js';
import { approvalCardDir, FileApprovalCardStore } from '../hitl/store.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { cardHitlAsk, heldLineTitle, type ConfirmDecision } from './card-hitl.js';
import type { HitlAnswer, HitlAsk, HitlRequest } from './control.js';
import { hitlQuestion } from './control-cli.js';

/**
 * The HITL ask for `els mcp serve`. Stdin is the JSON-RPC protocol, so the person is asked
 * out-of-band through the wired confirm channels (telegram/pushcut/… — the same race
 * `requestConfirmation` runs everywhere). A channel approving → 'approve'; a channel
 * answering no → 'deny'; every channel silent until the timeout → 'timeout' (the door
 * audits 'timeout' and never sends the line — fail-closed). Zero wired channels falls
 * back to deny immediately: no unapproved dangerous `do` is ever sent.
 */
export function mcpHitlAsk(opts: Pick<ConfirmOpts, 'channels' | 'timeoutMs'> = {}): HitlAsk {
  return async (request: HitlRequest): Promise<HitlAnswer> => {
    const result = await requestConfirmation({
      prompt: hitlQuestion(request),
      header: 'els MCP approval',
      requestId: `els-mcp-hitl-${Date.now()}`,
      ...opts,
    });
    if (result.answer) return 'approve';
    return result.channel === 'timeout' ? 'timeout' : 'deny';
  };
}

/**
 * The confirm channels as a decision that may be «nobody decided» (null): zero wired channels, all failed, or silent
 * until the timeout. Raced against the approval card (card-hitl.ts), where null must not end the wait.
 */
export function mcpConfirmDecision(opts: Pick<ConfirmOpts, 'channels' | 'timeoutMs'> = {}): ConfirmDecision {
  return async (request: HitlRequest) => {
    const result = await requestConfirmation({ prompt: hitlQuestion(request), header: 'els MCP approval', requestId: `els-mcp-hitl-${Date.now()}`, ...opts });
    if (result.channel === 'all-failed' || result.channel === 'timeout') return null;
    return result.answer ? 'approve' : 'deny';
  };
}

/**
 * DESKTOP-SHELL-1 scene 8: the door's person-ask for `els mcp serve` = ONE approval card in this host's card store
 * (answerable once from the desktop Agents row, the PWA Agents view, Telegram) raced with the confirm channels.
 * Same window as the confirm race (DEFAULT_TIMEOUT_MS); nobody answers → `timeout` → the door never sends the line.
 */
export function mcpCardHitlAsk(opts: Pick<ConfirmOpts, 'channels' | 'timeoutMs'> & { readonly stateRoot?: string } = {}): HitlAsk {
  const confirm = mcpConfirmDecision(opts);
  let store: FileApprovalCardStore;
  try { store = new FileApprovalCardStore(approvalCardDir(opts.stateRoot ?? elanousStateRoot())); }
  catch { return async (request) => (await confirm(request)) ?? 'deny'; }
  return cardHitlAsk({ store, ttlMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, title: heldLineTitle, confirm });
}

/** Test seam: the channels a fake backend races. */
export function fakeConfirmChannel(answer: boolean | 'timeout', name = 'test'): ConfirmChannel {
  return {
    name,
    request: async () => (answer === 'timeout' ? await new Promise<null>(() => {}) : answer),
    cancel: () => {},
  };
}
