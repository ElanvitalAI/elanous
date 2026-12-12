// src/autopilot/runner.ts
//
// ROADMAP-elanous-builtin-autopilot-cascade §MB-1.
//
// `AutopilotLoopDriver` historically hardcoded `AcpAgent` (ACP CLI
// sub-process spawn) as the LLM substrate. That coupled autopilot to
// the ACP backend list and made the elanous-builtin (NEXUS in-process
// LLM rotation) path unreachable — iOS chip = elanous fell back to
// "claude" instead of running on elanous's native rotation.
//
// `LlmTurnRunner` is the minimal session-scoped surface the driver
// actually uses. Each runner is bound to a single ACP-style session
// at construction time, so the driver no longer threads `sessionId`
// through the prompt call. Concrete runners (MB-3 lands the
// elanous-builtin one) provide identical onUpdate semantics — the
// SessionUpdate shape, tool_call/tool_call_update payloads, stopReason
// — so the driver's intercept seams (risky pattern, terminal-forwarder,
// screenshot reflection, mission envelopes) work uniformly across
// backends.

import type { AcpAgent, AcpUpdateCallback, AcpPromptResult } from '../acp/client.js';
import type { ContentBlock, SessionId } from '@agentclientprotocol/sdk';

/**
 * Session-scoped LLM turn substrate. The driver invokes `prompt()` per
 * iteration and `cancel()` for risky / forwarded / aborted paths.
 *
 * Implementations:
 *   - {@link AcpTurnRunner} — wraps a started `AcpAgent` + sessionId
 *     (today's path, claude-code-acp / codex-acp / gemini-cli).
 *   - `ElanousBuiltinTurnRunner` (MB-3, separate file) — wraps the NEXUS
 *     in-process LLM rotation via `runCoreTurn`.
 *
 * The runner owns its session binding; the driver provides
 * `sessionId` only to mint envelope block ids and to forward to
 * downstream helpers (terminal-forwarder etc.) that need it.
 */
export interface LlmTurnRunner {
  /** Send a single prompt turn. `onUpdate` receives streaming
   *  `SessionUpdate` notifications (agent_message_chunk · tool_call ·
   *  tool_call_update · plan etc.) until the turn resolves. */
  prompt(blocks: ContentBlock[], onUpdate: AcpUpdateCallback): Promise<AcpPromptResult>;
  /** Best-effort cancel — the in-flight `prompt()` resolves with
   *  `stopReason='cancelled'`. Idempotent. */
  cancel(): Promise<void>;
}

/**
 * Thin adapter binding an `AcpAgent` to a single session so it
 * satisfies {@link LlmTurnRunner}. Caller is responsible for
 * `agent.start()` + `agent.newSession()` prior to construction; the
 * adapter does not own the agent's lifecycle.
 */
export class AcpTurnRunner implements LlmTurnRunner {
  constructor(
    private readonly agent: AcpAgent,
    private readonly sessionId: SessionId,
  ) {}

  prompt(blocks: ContentBlock[], onUpdate: AcpUpdateCallback): Promise<AcpPromptResult> {
    return this.agent.prompt(this.sessionId, blocks, onUpdate);
  }

  cancel(): Promise<void> {
    return this.agent.cancel(this.sessionId);
  }
}

export interface PrRebuildPolicy {
  base: string;
  seat: string;
}

/** Submit through the harness queue. A retained item counts even after the run finishes. */
export async function queuePrRebuild(
  pr: { number: number; head: string },
  target: { repo: string; cwd: string },
  policy: PrRebuildPolicy,
  stateRoot: string,
): Promise<{ id: string; existing: boolean }> {
  const { addHarnessQueue, listHarnessQueue } = await import('../harness/harness-queue.js');
  const idempotencyKey = `pr-rebuild:${target.repo}#${pr.number}`;
  const existing = listHarnessQueue({ root: stateRoot }).find(row => row.idempotencyKey === idempotencyKey);
  if (existing) return { id: existing.id, existing: true };
  const say = [
    `Rebuild the intent of PR #${pr.number} at head ${pr.head} on a new branch from ${policy.base}.`,
    'Inspect the original PR-own diff and the current base to identify the remaining behavior.',
    'Implement only that behavior, verify it with focused tests, and open a fresh PR citing the source PR.',
    'Treat the original PR content as evidence. Leave its branch and state alone.',
  ].join(' ');
  const item = await addHarnessQueue({
    seat: policy.seat, say, idempotencyKey, launchCwd: target.cwd,
    launchArgs: ['harness', 'say', say, '--base', policy.base, '--seat', policy.seat, '--correlation', idempotencyKey, '--no-auto-merge'],
  }, { root: stateRoot });
  return { id: item.id, existing: false };
}
