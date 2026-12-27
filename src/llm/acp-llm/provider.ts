// ACP-NATIVE-LLM — an ACP agent CLI (agy · Claude Code) as one LLM provider.
//
//   streamLLM(messages, { model: 'agy:gemini-4-neon-high' })
//   streamLLM(messages, { model: 'claude:claude-opus-5-5', tools })
//
// No setup beyond the vendor's own sign-in: the backend is found on PATH and the
// user's subscription login is used (billing env is scrubbed by the shared ACP
// client). The graph above sees the same `LLMStreamEvent`s as from an API
// provider: text deltas, `tool_call`s, `usage`, `finish`. Failures are
// `AcpLlmError` with a status the fallback layer reads (401/429/503/504/502) and
// a sentence a person can act on.
//
// PR 2 (ACP-LLM-PR2):
//   tools    — served to the agent as an MCP server (mcp-bridge.ts); the agent's
//              own tool use calls it, the call goes up as a `tool_call` event and
//              the ACP turn waits («parks») until the caller's next call brings
//              the `tool_result`. JSON reply emulation stays as the fallback.
//   media    — images of every turn, audio, other media as embedded resources.
//   session  — the next turn of a conversation continues the session that holds
//              it (same session · resume · load · fork) and sends only the new turn.
//   steering — urgent user input is injected into the running answer when the
//              peer advertises steering; goals are set through `acpLlmSteer`.
import { createHash, randomUUID } from 'node:crypto';
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../../llm/types.js';
import { debug, redactSecretText } from '../../debug/log.js';
import { tuiSeat } from '../../tui/slash/model.js';
import { classNoticeLocale } from '../../kit/compute-grant/class-ended.js';
import { noteLlmRoute } from '../../llm/fallback-active.js';
import { loadLlmCatalog } from '../../kit/resource-facts/llm-catalog.js';
import type { AcpPermissionApprovalRequest } from '../../acp/client.js';
import { abortEndKind } from '../../acp/turn-budget.js';
import { onUrgentSteer } from '../../session/urgent-steer.js';
import { ACP_LLM_BACKENDS, acpBackendInstalled, buildSessionMeta, effortOptionValue, mcpToolMatcher, modelWithEffort, parseAcpModelRef, type AcpLlmBackendId, type AcpLlmBackendProfile, type McpToolMatcher } from './backends.js';
import { conversationKey, splitForContinuation } from './conversation.js';
import { AcpLlmError, acpLlmErrorMessage, classifyAcpLlmError, redactAcpReasonText } from './errors.js';
import { ACP_LLM_MCP_SERVER_NAME, acpLlmMcpBridge, withAcpMcpToolAliases, type BridgeRoute, type BridgeToolCall, type McpTransport } from './mcp-bridge.js';
import { openingStep, type AcpLlmPool, type Lease, type PoolAgent } from './pool.js';
import { mapMessagesToAcpPrompt, acpSessionSystem, parseContractReply, reaskText, type AcpPromptBlock, type MappedAcpPrompt, type ParsedReply } from './prompt.js';
import { ACP_STEERING_METHOD, mcpCallOf, rateLimitRejected, readPromptUsage, readSessionUpdate, toolLabelOf } from './protocol.js';
import { goalMethod, peerCaps, pickMcpTransport, steeringSupported } from './capabilities.js';
import { acpLlmPoolFor } from './pool-registry.js';

export { acpLlmCapabilities, pickMcpTransport, type AcpLlmCapabilities } from './capabilities.js';
export { acpLlmPoolFor, disposeAcpLlmPools } from './pool-registry.js';
export { readAcpSubscriptionUsage } from './subscription-usage.js';

/** The same turn-end when the call does have tools of ours: saying «not available» here made the model give the work up (12-25). */
const afterDenyWithTools = (tools: readonly string[]): string =>
  `That tool is refused here. Your tools come from the MCP server "${ACP_LLM_MCP_SERVER_NAME}": ${tools.join(', ')}. Go on with the task and call those.`;
/** Refused calls that end a turn empty before the call is given up on. */
const DENY_REASKS = 2;
const AGY_AFTER_DENY = 'Tools are not available in this conversation. Reply now with your answer, using only the text you were given.';

/** The name a person knows a model id by (the model list's label); an id the list does not hold stays as it is. */
function modelLabel(id: string): string {
  try { return loadLlmCatalog().models.find((m) => m.routes.some((r) => r.modelId === id))?.label ?? id; } catch { return id; }
}

function lastUserText(messages: LLMMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return m.content.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join(' ');
    }
  }
  return '';
}

function modelNotOfferedNotice(askedId: string, actualName: string, userText: string): string {
  const askedName = modelLabel(askedId);
  const korean = classNoticeLocale(userText, process.env, Intl.DateTimeFormat().resolvedOptions().locale)?.toLowerCase().startsWith('ko');
  return korean
    ? `고르신 ${askedName} 을 지금 쓸 수 없어 ${actualName}(으)로 답합니다.`
    : `${askedName} is not available right now, so ${actualName} is answering.`;
}

/** Per-call measurements (also logged as `llm.acp call`). */
export interface AcpCallMetrics {
  backend: string;
  model: string | null;
  worker: number | null;
  warmProcess: boolean;
  warmSession: boolean;
  /** Lease + session ready (ms). */
  openMs: number;
  totalMs: number;
  /** Prompts sent in the session by this call (1 = one question, one answer; 0 = a parked turn continued). */
  prompts: number;
  /** Distinct tool calls the vendor agent itself started (should be 0: our MCP tools are not counted). */
  agentToolCalls: number;
  permissionAsked: number;
  permissionDenied: number;
  emulatedToolCalls: number;
  /** Tool calls the agent made through our MCP server and this call yielded. */
  nativeToolCalls: number;
  /** How tools reached the model: MCP transport, JSON emulation, or none asked. */
  tools: McpTransport | 'emulated' | 'none';
  /** How the session was had: fresh · same open session · resumed · loaded · forked · a parked turn continued. */
  session: 'fresh' | 'same' | 'resume' | 'load' | 'fork' | 'parked';
  /** Urgent user input injected into the running answer. */
  steered: number;
  stopReason: string | null;
  attempts: number;
  /** ACP-PARITY-EFFORT — the reasoning effort asked of a backend that takes it as a session option, and whether the peer took it (null = none asked / no option). */
  effort: { asked: string; applied: boolean } | null;
  /** ACP-MCP-TOOL-LOSS — sessions opened without our tools and set aside before the prompt (each logged `mcp-tools-missing`). */
  toolsReattached?: number;
}

interface AcpResponseComplete {
  provider: `${AcpLlmBackendId}-acp`;
  seat: string | null;
  sessionId: string | null;
  model: string | null;
  stopReason: string;
  durationMs: number;
  textChars: number;
}

type Item =
  | { kind: 'text'; delta: string }
  | { kind: 'context_window'; used: number; size: number }
  | { kind: 'tool'; call: BridgeToolCall }
  | { kind: 'done'; stopReason: string; usage?: unknown }
  | { kind: 'error'; error: unknown };

/** Callback-to-iterator channel: the ACP client and the MCP bridge push, the generator pulls. */
class Channel {
  private items: Item[] = [];
  private wake: (() => void) | null = null;
  push(item: Item): void { this.items.push(item); this.wake?.(); this.wake = null; }
  unshift(item: Item): void { this.items.unshift(item); this.wake?.(); this.wake = null; }
  /** Next item, or null when `timeoutMs` passes first. */
  async next(timeoutMs: number): Promise<Item | null> {
    if (!this.items.length) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((r) => { this.wake = r; timer = setTimeout(r, Math.max(1, timeoutMs)); });
      clearTimeout(timer);
      this.wake = null;
    }
    return this.items.shift() ?? null;
  }
}

/**
 * CAPSULE-RUN-TO-COMPLETION (대표 12-03 22:5x) — an ACP prompt that stopped on a cap is a cut-off answer, not a finished one.
 * `max_turn_requests` (the agent's own turn cap) and `max_tokens` become `length`, which the core turn reads as `max_turns`
 * (src/core-turn/provider-stop-reason.ts) — its continuation picks the work up. Only `end_turn`/`refusal`/`cancelled`
 * (and an unknown reason) end as `stop`. Before this, a claude:/agy: worker that ran out of turns read as done.
 */
export function acpFinishReason(stopReason: string | null | undefined): 'length' | 'stop' {
  return stopReason === 'max_tokens' || stopReason === 'max_turn_requests' ? 'length' : 'stop';
}

function hashKey(model: string | undefined, meta: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify([model ?? '', meta])).digest('hex').slice(0, 16);
}

function toolsKeyOf(opts: LLMOpts): string {
  return opts.tools?.length ? createHash('sha256').update(JSON.stringify(opts.tools.map((t) => [t.name, t.description, t.parameters]))).digest('hex').slice(0, 16) : '';
}

/** Mutable per-call view a running turn reports into (replaced when a later call continues the turn). */
interface CallView {
  metrics: AcpCallMetrics;
  rejected: { resetAt?: string } | null;
}

/** One ACP session in use by a call — and, while it waits for tool results, between calls. */
interface LiveTurn {
  /** The model named when the session was opened (Conversation.named). */
  named?: string;
  backend: AcpLlmBackendId;
  profile: AcpLlmBackendProfile;
  pool: AcpLlmPool;
  lease: Lease;
  sessionId: string;
  meta: Record<string, unknown>;
  model: string | undefined;
  fallbackNotice?: { requested: string; actualName: string };
  route: BridgeRoute | null;
  transport: McpTransport | null;
  toolsKey: string;
  mapped: MappedAcpPrompt;
  view: CallView;
  channel: Channel;
  /** Text of the current prompt so far. */
  text: string;
  /** Vendor tool ids seen (ours excluded). */
  agentTools: Set<string>;
  ourLabels: McpToolMatcher;
  /** Tool calls yielded and waiting for the caller's results. */
  pending: Map<string, BridgeToolCall>;
  /** Native tool calls made in this turn (mustCall check). */
  toolCallsMade: number;
  promptInFlight: boolean;
  /** Settles when the peer answers the current prompt (any outcome) or its process exits. */
  promptSettled: Promise<void>;
  promptDone: boolean;
  /** The error this call's AbortSignal ended it with — a prompt asked for after it is never sent. */
  abortError?: Error;
  parkTimer?: ReturnType<typeof setTimeout>;
  /** eln session that may steer this turn. */
  elnSessionId?: string;
  undelivered: string[];
}

/** Turns waiting for tool results, by the tool-call id the caller will send back. */
const parked = new Map<string, LiveTurn>();
/** ACP session in use per eln session (steering · goal). */
const steerable = new Map<string, { pool: AcpLlmPool; agent: PoolAgent; sessionId: string }>();

/** Plain text of a user message that carries no tool results (a mid-turn interjection), or null when it carries any. */
function interjectionText(m: LLMMessage): string | null {
  if (m.role !== 'user') return null;
  if (typeof m.content === 'string') return m.content;
  if (m.content.some((b) => b.type === 'tool_result')) return null;
  return m.content.map((b) => (b.type === 'text' ? b.text : '')).filter(Boolean).join('\n');
}

function takeParked(backend: AcpLlmBackendId, messages: readonly LLMMessage[]): { turn: LiveTurn; results: Map<string, { text: string; isError: boolean }>; after: string[] } | null {
  // ACP-MCP-TOOL-LOSS — the tool loop may add the user's mid-turn input (mail, an urgent line) as its own user message after
  // the tool results (src/llm.ts `drained-mid-turn`). Those messages still continue the parked turn: their text goes to the
  // same session as the next prompt. Before, the results were not found, a fresh session was opened and the parked one
  // stayed held for toolResultWaitMs — a ghost holding a worker, its later tool calls hanging (eln OP 12-04 05:58Z).
  let end = messages.length;
  const after: string[] = [];
  while (end > 0) {
    const t = interjectionText(messages[end - 1]!);
    if (t === null) break;
    if (t.trim()) after.unshift(t);
    end--;
  }
  const last = messages[end - 1];
  if (!last || last.role !== 'user' || typeof last.content === 'string') return null;
  const results = new Map<string, { text: string; isError: boolean }>();
  for (const b of last.content) {
    if (b.type !== 'tool_result') continue;
    const text = typeof b.content === 'string' ? b.content : b.content.map((c) => (c.type === 'text' ? c.text : `[image ${c.mediaType}]`)).join('\n');
    results.set(b.tool_use_id, { text, isError: b.isError === true });
  }
  let turn: LiveTurn | undefined;
  for (const id of results.keys()) {
    const t = parked.get(id);
    if (!t || t.backend !== backend || (turn && t !== turn)) return null;
    turn = t;
  }
  if (!turn) return null;
  for (const id of turn.pending.keys()) parked.delete(id);
  if (turn.parkTimer) clearTimeout(turn.parkTimer);
  delete turn.parkTimer;
  return { turn, results, after };
}

/** HQ-ACP-RELAY — one ender per provider instance: end every parked turn of one eln session (a relayed capsule closed or went
 *  silent). Returns how many turns were ended. */
// One per backend (the latest provider instance's): instances are cached per backend (route.ts `inners`), so nothing accumulates.
const parkedEnders = new Map<AcpLlmBackendId, (elnSessionId: string, reason: string) => number>();
export function endAcpParkedForSession(elnSessionId: string, reason: string): number {
  let n = 0;
  for (const end of parkedEnders.values()) n += end(elnSessionId, reason);
  return n;
}

/** Parked turns of one eln session that a new, unrelated call of that session has left behind. */
function parkedOf(backend: AcpLlmBackendId, elnSessionId: string): LiveTurn[] {
  const out = new Set<LiveTurn>();
  for (const t of parked.values()) if (t.backend === backend && t.elnSessionId === elnSessionId) out.add(t);
  return [...out];
}

/** True when `session/new` failed because the peer rejected `mcpServers` (not auth, quota, timeout, or process exit). */
function isMcpServersUnsupportedError(error: unknown): boolean {
  if (error instanceof AcpLlmError && (error.routeAway || error.kind === 'timeout' || error.kind === 'aborted')) return false;
  const inner = error instanceof AcpLlmError && error.cause !== undefined ? error.cause : error;
  if ((inner as { name?: unknown })?.name === 'AcpAuthRequiredError') return false;
  const code = typeof (inner as { code?: unknown })?.code === 'number' ? (inner as { code: number }).code : null;
  const base = inner instanceof Error ? inner.message
    : inner && typeof inner === 'object' ? JSON.stringify(inner) : String(inner);
  const raw = error instanceof AcpLlmError ? error.raw : '';
  const data = inner && typeof inner === 'object' ? (inner as { data?: unknown }).data : undefined;
  const msg = [base, raw, data !== undefined ? (typeof data === 'string' ? data : JSON.stringify(data)) : ''].filter(Boolean).join(' ');
  if (/not found|ENOENT|exited|timeout|auth|oauth|quota|rate.?limit/i.test(msg) && !/mcp/i.test(msg)) return false;
  if (/mcpServers|mcp.?not.?supported|unsupported.?mcp/i.test(msg)) return true;
  return code === -32602 || code === -32601;
}

/** The one entry point for steering an ACP-backed answer: inject `text` into the running answer of eln session
 *  `elnSessionId`, or set/clear its `goal` (claude `_session/goal`). Uses what the peer advertises; nothing to switch on. */
export async function acpLlmSteer(elnSessionId: string, input: { text: string } | { goal: string | null }): Promise<'injected' | 'not-running' | 'goal-set' | 'goal-cleared' | 'unsupported' | 'no-session'> {
  const live = steerable.get(elnSessionId);
  if (!live || !live.agent.alive) return 'no-session';
  try {
    if ('text' in input) {
      if (!steeringSupported(live.pool)) return 'unsupported';
      const r = await live.agent.extRequest(ACP_STEERING_METHOD, {
        sessionId: live.sessionId, prompt: [{ type: 'text', text: input.text }], _meta: { steering: { idleBehavior: 'promptRequired' } },
      });
      return r?.outcome === 'injected' ? 'injected' : 'not-running';
    }
    const method = goalMethod(live.pool);
    if (!method) return 'unsupported';
    await live.agent.extRequest(method, input.goal === null
      ? { sessionId: live.sessionId, action: 'clear' }
      : { sessionId: live.sessionId, action: 'set', objective: input.goal });
    return input.goal === null ? 'goal-cleared' : 'goal-set';
  } catch (error) {
    // The session closed since (kept-session budget, worker recycled): nothing to steer.
    debug.log('llm.acp', 'steer-failed', { message: redactSecretText((error as Error).message ?? String(error)).slice(0, 200) }, { level: 'warn' });
    steerable.delete(elnSessionId);
    return 'no-session';
  }
}

export interface AcpLlmProviderDeps {
  /** Pool override (tests: fixture backend spec, small policy). */
  pool?: AcpLlmPool;
  /** Binary presence check for `available()` (default: the shared ACP bin resolver). */
  installed?: () => boolean;
  onMetrics?: (m: AcpCallMetrics) => void;
}

export function makeAcpLlmProvider(backend: AcpLlmBackendId, deps: AcpLlmProviderDeps = {}): LLMProvider {
  // The pool's profile is the one in force (a test or a caller may hand a pool with its own declaration).
  const profile = deps.pool?.profile ?? ACP_LLM_BACKENDS[backend];
  const pool = (): AcpLlmPool => deps.pool ?? acpLlmPoolFor(backend);
  const installed = deps.installed ?? (() => acpBackendInstalled(profile));
  const notifiedModelMismatch = new Set<string>();

  /** Start one prompt on the turn's session; updates and our tool calls flow into `turn.channel`. */
  function startPrompt(turn: LiveTurn, blocks: AcpPromptBlock[]): void {
    turn.channel = new Channel();
    // ACP-ABORT-HONOR: an abort that fired before this prompt (while the session opened, between prompts) pushed its error
    // into the channel just replaced; the signal fires once, so carry the error over and never send the prompt.
    if (turn.abortError) { turn.channel.push({ kind: 'error', error: turn.abortError }); return; }
    turn.view.metrics.prompts++;
    turn.text = '';
    turn.promptInFlight = true;
    turn.promptDone = false;
    const channel = turn.channel;
    const agent = turn.lease.agent;
    let finished = false;
    let settle!: () => void;
    turn.promptSettled = new Promise<void>((r) => { settle = r; });
    const settled = (): void => { turn.promptDone = true; settle(); };
    // A child that exits mid-turn may leave the prompt request unanswered — race its exit too.
    void agent.whenExited().then(() => { settled(); if (!finished) channel.push({ kind: 'error', error: new Error('ACP agent process exited during the answer') }); });
    if (turn.route) turn.route.onCall = (call) => channel.push({ kind: 'tool', call });
    agent.prompt(turn.sessionId, blocks as never, (update) => {
      for (const ev of readSessionUpdate(update)) {
        if (ev.type === 'text') channel.push({ kind: 'text', delta: ev.delta });
        else if (ev.type === 'usage_window') channel.push({ kind: 'context_window', used: ev.used, size: ev.size });
        else if (ev.type === 'tool') {
          if (!((ev.label && turn.ourLabels.has(ev.label)) || turn.ourLabels.hasCall(ev.mcp))) { turn.agentTools.add(ev.id); turn.view.metrics.agentToolCalls = turn.agentTools.size; }
        } else if (ev.type === 'rate_limit' && rateLimitRejected(ev.status)) turn.view.rejected = ev.resetAt ? { resetAt: ev.resetAt } : {};
      }
    }).then((r) => { finished = true; settled(); channel.push({ kind: 'done', stopReason: String(r.stopReason ?? 'end_turn'), ...(r.usage !== undefined ? { usage: r.usage } : {}) }); },
      (error: unknown) => { finished = true; settled(); channel.push({ kind: 'error', error }); });
  }

  /** Pull the running prompt until it ends or asks for tools. Text streams live when `live`. */
  async function* drive(turn: LiveTurn, live: boolean, deadlineAt: number, answerMs: number, onYield: () => void): AsyncGenerator<LLMStreamEvent, { kind: 'done'; stopReason: string; usage?: unknown } | { kind: 'tools'; calls: BridgeToolCall[] }, unknown> {
    const timedOut = (): never => {
      void turn.lease.agent.cancel(turn.sessionId).catch(() => { /* gone */ });
      throw new Error(`ACP answer timeout (${answerMs}ms)`);
    };
    for (;;) {
      const item = await turn.channel.next(deadlineAt - pool().now());
      if (turn.abortError) throw turn.abortError;
      if (!item) timedOut();
      if (item!.kind === 'text') {
        turn.text += item!.delta;
        if (live) { onYield(); yield { type: 'text', delta: item!.delta }; }
        continue;
      }
      if (item!.kind === 'context_window') {
        yield { type: 'context_window', used: item!.used, size: item!.size };
        continue;
      }
      if (item!.kind === 'error') { turn.promptInFlight = false; throw item!.error; }
      if (item!.kind === 'done') { turn.promptInFlight = false; return item!; }
      // Tool call(s): gather the ones the agent sends together (parallel calls), then hand them up.
      const calls = [item!.call];
      for (;;) {
        const more = await turn.channel.next(turn.pool.policy.toolCoalesceMs);
        if (turn.abortError) throw turn.abortError;
        if (!more) break;
        if (more.kind === 'tool') { calls.push(more.call); continue; }
        if (more.kind === 'text') { turn.text += more.delta; if (live) { onYield(); yield { type: 'text', delta: more.delta }; } continue; }
        turn.channel.unshift(more);
        break;
      }
      const open = calls.filter((c) => !c.settled);
      if (open.length) return { kind: 'tools', calls: open };
    }
  }

  /**
   * ACP-ABORT-HONOR — give the worker back after a turn ended early. A prompt the peer already answered frees the worker as
   * `keep` says. A prompt still running (session/cancel sent) holds the worker for the pool's stop grace
   * (graphs/policies/acp-pool.yaml `stop_grace_ms`) — the caller already has its error: a peer that ends it in time keeps
   * its process when `keep`; a peer that ignores the cancel is dropped, so the pool stops its child (SIGTERM, then SIGKILL
   * on its pid) instead of leaving a busy slot.
   */
  function releaseAfterCancel(turn: LiveTurn, keep: boolean): void {
    if (turn.promptDone) { finishTurn(turn, { healthy: keep }); return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<'grace'>((r) => { timer = setTimeout(() => r('grace'), turn.pool.policy.stopGraceMs); });
    void Promise.race([turn.promptSettled.then(() => 'settled' as const), grace]).then((outcome) => {
      clearTimeout(timer);
      if (outcome === 'grace') debug.log('llm.acp', 'cancel-ignored', { backend, sessionId: turn.sessionId, graceMs: turn.pool.policy.stopGraceMs }, { level: 'warn' });
      finishTurn(turn, { healthy: keep && outcome === 'settled' && turn.lease.agent.alive });
    });
  }

  /** Park a turn that asked for tools: its worker stays held until the caller returns the results or the wait ends. */
  function park(turn: LiveTurn): void {
    for (const id of turn.pending.keys()) parked.set(id, turn);
    turn.parkTimer = setTimeout(() => endParked(turn, 'tool-wait-expired', 'The caller did not return a result for this call.'), turn.pool.policy.toolResultWaitMs);
    (turn.parkTimer as { unref?: () => void }).unref?.();
  }

  /** End a parked turn now: its open calls get an error, the vendor turn is cancelled, the worker goes back. */
  parkedEnders.set(backend, (elnSessionId, reason) => {
    const stale = parkedOf(backend, elnSessionId);
    for (const t of stale) endParked(t, 'relay-session-closed', reason);
    return stale.length;
  });

  function endParked(turn: LiveTurn, event: 'tool-wait-expired' | 'parked-superseded' | 'relay-session-closed' | 'parked-tools-grew', reason: string): void {
    if (turn.parkTimer) clearTimeout(turn.parkTimer);
    delete turn.parkTimer;
    for (const id of turn.pending.keys()) parked.delete(id);
    debug.log('llm.acp', event, { backend: turn.backend, pending: turn.pending.size, sessionId: turn.sessionId }, { level: 'warn' });
    for (const call of turn.pending.values()) call.answer({ text: reason, isError: true });
    turn.pending.clear();
    void turn.lease.agent.cancel(turn.sessionId).catch(() => { /* gone */ });
    finishTurn(turn, { healthy: true });
  }

  /** Give the worker back. A healthy, answered conversation keeps its session open for the next turn. */
  function finishTurn(turn: LiveTurn, outcome: { healthy: boolean; remember?: LLMMessage[]; prewarm?: boolean }): void {
    if (turn.route) turn.route.onCall = null;
    const keep = outcome.healthy && !!outcome.remember;
    // A kept session stays steerable between turns (a goal can be set on it); a closed one does not.
    if (!keep && turn.elnSessionId && steerable.get(turn.elnSessionId)?.sessionId === turn.sessionId) steerable.delete(turn.elnSessionId);
    if (keep) {
      turn.pool.rememberConversation(conversationKey(outcome.remember!), {
        sessionId: turn.sessionId, worker: turn.lease.worker, toolsKey: turn.toolsKey, route: turn.route, meta: turn.meta, ...(turn.named ? { named: turn.named } : {}),
      });
    } else turn.route?.close('The call ended.');
    turn.lease.release({
      healthy: outcome.healthy, sessionId: turn.sessionId, keepSession: keep,
      ...(outcome.prewarm ? { nextMeta: turn.meta, nextKey: hashKey(turn.model, turn.meta) } : {}),
    });
  }

  /** Open (or reopen) the session for a fresh call or the next turn of a conversation. */
  async function openTurn(p: AcpLlmPool, messages: LLMMessage[], opts: LLMOpts, metrics: AcpCallMetrics, attempt: number): Promise<LiveTurn> {
    const split = attempt === 1 ? splitForContinuation(messages) : null;
    const conv = split ? p.takeConversation(split.prefixKey) : null;
    const lease = await p.lease(opts.signal, conv?.worker ?? null);
    const opening = <T>(step: () => Promise<T>) => openingStep(opts.signal, step);
    metrics.worker = lease.worker;
    metrics.warmProcess = lease.warmProcess;
    let route: BridgeRoute | null = null;
    try {
      const wantsTools = !!opts.tools?.length && opts.toolChoice !== 'none';
      let transport = wantsTools ? pickMcpTransport(profile, lease.agent) : null;
      metrics.tools = !wantsTools ? 'none' : transport ?? 'emulated';
      let toolsKey = transport ? toolsKeyOf(opts) : '';
      const system = acpSessionSystem(messages);
      const asked = parseAcpModelRef(opts.model)?.backend === backend ? parseAcpModelRef(opts.model)!.model : undefined;
      const unlisted = asked && p.unlisted.has(asked) ? asked : undefined;
      let meta = buildSessionMeta(profile, system, transport ? ACP_LLM_MCP_SERVER_NAME : undefined, unlisted);
      /** ACP-MCP-TOOL-LOSS — did the session just opened on `r` get our tools? Only asked of a backend that reads the
       *  list while it opens (`mcp.listsOnSessionOpen`); a miss is logged, never silent. */
      const toolsAttached = async (r: BridgeRoute | null, sid: string, h: AcpCallMetrics['session']): Promise<boolean> => {
        if (!r || !profile.mcp.listsOnSessionOpen) return true;
        if (await opening(() => r.waitListed(p.policy.mcpListGraceMs))) return true;
        metrics.toolsReattached = (metrics.toolsReattached ?? 0) + 1;
        debug.log('llm.acp', 'mcp-tools-missing', {
          backend, how: h, sessionId: sid, seen: [...r.seen], reattach: metrics.toolsReattached, graceMs: p.policy.mcpListGraceMs,
        }, { level: 'warn' });
        return false;
      };
      const caps = lease.agent.getCapabilities();
      let sessionId: string | undefined;
      let how: AcpCallMetrics['session'] = 'fresh';
      const newRoute = async (): Promise<BridgeRoute | null> => (transport ? acpLlmMcpBridge().open(opts.tools!) : null);
      // A session keeps the model it was opened with when that one was named at open: another model means a new session.
      if (conv && conv.toolsKey === toolsKey && conv.named === unlisted) {
        // Checked after the lease: our own worker reads busy, so «same worker» is tested first.
        const sameWorker = conv.worker === lease.worker;
        const where = sameWorker ? 'mine' : p.liveOn(conv.worker, conv.sessionId);
        try {
          if (sameWorker && lease.takeLive(conv.sessionId)) {
            sessionId = conv.sessionId; route = conv.route; how = 'same';
          } else if (where === 'busy' && caps?.session.fork) {
            route = await newRoute();
            const servers = route ? [route.entry(transport!)] : [];
            const forked = await opening(() => lease.agent.forkSession({ sessionId: conv.sessionId, mcpServers: servers as never, _meta: meta }));
            if (profile.session.forkNeedsResume) await opening(() => lease.agent.resumeSession({ sessionId: forked.sessionId, mcpServers: servers as never, _meta: meta }));
            sessionId = forked.sessionId; how = 'fork';
          } else if ((where === 'no' || where === 'mine') && (caps?.session.resume || caps?.loadSession)) {
            route = await newRoute();
            const servers = route ? [route.entry(transport!)] : [];
            if (caps.session.resume) { await opening(() => lease.agent.resumeSession({ sessionId: conv.sessionId, mcpServers: servers as never, _meta: meta })); how = 'resume'; }
            else { await opening(() => lease.agent.loadSession({ sessionId: conv.sessionId, mcpServers: servers as never, _meta: meta })); how = 'load'; }
            sessionId = conv.sessionId;
          }
          // A continued session on a new route that did not read our tools: start over on a fresh session (below).
          if (sessionId && how !== 'same' && !(await toolsAttached(route, sessionId, how))) {
            route?.close('tools were not attached'); route = null; sessionId = undefined; how = 'fresh';
          }
        } catch (error) {
          if (opts.signal?.aborted) throw error;
          // A session the vendor no longer has (expired, other machine): start over with the transcript.
          debug.log('llm.acp', 'continue-failed', { backend, how, message: redactSecretText((error as Error).message ?? String(error)).slice(0, 200) }, { level: 'warn' });
          route?.close('continuation failed'); route = null; sessionId = undefined; how = 'fresh';
        }
      }
      let model: string | undefined = asked;
      if (model) model = modelWithEffort(profile, model, opts.reasoningEffort);
      const continued = !!sessionId;
      for (let tries = 0; !sessionId; tries++) {
        route = await newRoute();
        let opened: { sessionId: string; warmSession: boolean };
        try {
          opened = await opening(() => lease.openSession(meta, hashKey(model, meta), route ? [route.entry(transport!)] : []));
        } catch (error) {
          if (opts.signal?.aborted) throw error;
          if (route && isMcpServersUnsupportedError(error)) {
            route.close('mcpServers not supported by peer'); route = null;
            transport = null; toolsKey = ''; metrics.tools = 'emulated';
            meta = buildSessionMeta(profile, system, undefined, unlisted);
            debug.log('llm.acp', 'mcp-tools-emulated', {
              backend, reason: 'session-new-rejected',
              message: redactSecretText(error instanceof Error ? error.message : String(error)).slice(0, 200),
            }, { level: 'warn' });
            continue;
          }
          throw error;
        }
        if (!(await toolsAttached(route, opened.sessionId, 'fresh'))) {
          // The vendor started this session without our server: never prompt it (every call would be «No such tool»).
          route?.close('tools were not attached'); route = null;
          void lease.agent.closeSession(opened.sessionId).catch(() => { /* gone */ });
          // http was tried without being advertised: this version may not take it — the second try is stdio.
          if (transport === 'http' && profile.mcp.httpUnadvertised && !lease.agent.getCapabilities()?.mcp?.http) metrics.tools = transport = 'stdio';
          else if (tries >= 1 && profile.mcp.httpUnadvertised) {
            throw new AcpLlmError({ kind: 'tools_unattached', backend, raw: 'tools/list was not read while the session opened, twice', message: acpLlmErrorMessage(profile, 'tools_unattached') });
          } else if (tries >= 1) {
            // Twice in a row: the tools go as the JSON reply contract on a session without MCP — slower, never toolless.
            transport = null; toolsKey = ''; metrics.tools = 'emulated';
            meta = buildSessionMeta(profile, system, undefined, unlisted);
            debug.log('llm.acp', 'mcp-tools-emulated', { backend, reattach: metrics.toolsReattached ?? 0 }, { level: 'warn' });
          }
          continue;
        }
        if (metrics.toolsReattached) debug.log('llm.acp', 'mcp-tools-reattached', { backend, sessionId: opened.sessionId, reattach: metrics.toolsReattached });
        sessionId = opened.sessionId;
        metrics.warmSession = opened.warmSession;
      }
      if (!sessionId) throw new Error('ACP session was not opened'); // the loop above exits only with one
      let fallbackNotice: LiveTurn['fallbackNotice'];
      if (unlisted) metrics.warmSession ||= continued;
      else {
        if (continued) metrics.warmSession = true;
        const requested = model;
        const picked = requested ? await opening(() => lease.agent.selectSessionModel(sessionId!, requested)) : null;
        if (requested && !picked && profile.unlistedModel?.id.test(requested)) {
          // This version is taken by the session's own option, not from the list: open it once more, named that way
          // (also when a conversation changes to it: its next session gets the transcript).
          p.unlisted.add(requested);
          debug.log('llm.acp', 'model-named-at-open', { backend, model: requested });
          route?.close('opened again with the model named');
          lease.release({ healthy: true, sessionId });
          return openTurn(p, messages, opts, metrics, attempt); // not awaited: its failure is its own, this worker is already back
        }
        // The record names the model that answers, not the one that was asked for.
        const offered = lease.agent.getSessionModels(sessionId);
        model = picked?.modelId ?? offered?.currentModelId;
        if (requested && !picked) {
          debug.log('llm.acp', 'model-not-offered', { backend, requested }, { level: 'warn' });
          fallbackNotice = { requested, actualName: offered?.availableModels.find((m) => m.modelId === model)?.name ?? (model ? modelLabel(model) : `${backend} default`) };
        }
      }
      // Set only: the status line is cleared by the call gateway, which also knows the other providers.
      if (fallbackNotice) noteLlmRoute(opts.sessionId, {
        fallback: true, requestedProvider: `acp:${backend}`, requestedModel: fallbackNotice.requested,
        provider: `acp:${backend}`, model: model ?? null,
      });
      // ACP-PARITY-EFFORT — the caller's reasoning effort as the backend's effort option (claude); agy encodes it in the model id above.
      const effort = effortOptionValue(profile, opts.reasoningEffort);
      if (effort && profile.effortOption) {
        // A local failure (SDK method gone, link dead) throws out of here; only a peer refusal returns false.
        const applied = await opening(() => lease.agent.setSessionConfigOption(sessionId!, profile.effortOption!.configId, effort));
        metrics.effort = { asked: effort, applied };
        if (!applied) debug.log('llm.acp', 'effort-not-applied', { backend, effort, model: model ?? null }, { level: 'warn' });
      }
      metrics.session = how;
      metrics.model = model ?? null;
      const mapped = mapMessagesToAcpPrompt(messages, opts, peerCaps(lease.agent), {
        nativeTools: !!transport, ...(how !== 'fresh' && split ? { tailFrom: split.tailFrom } : {}),
      });
      const ourLabels = mcpToolMatcher(profile, ACP_LLM_MCP_SERVER_NAME, (transport ? withAcpMcpToolAliases(opts.tools!) : []).map((t) => t.name));
      return {
        backend, profile, pool: p, lease, sessionId, meta, model, ...(unlisted ? { named: unlisted } : {}), ...(fallbackNotice ? { fallbackNotice } : {}), route, transport, toolsKey, mapped,
        view: { metrics, rejected: null }, channel: new Channel(), text: '', agentTools: new Set(), ourLabels,
        pending: new Map(), toolCallsMade: 0, promptInFlight: false, promptSettled: Promise.resolve(), promptDone: true, undelivered: [],
      };
    } catch (error) {
      route?.close('open failed');
      lease.release({ healthy: false });
      throw error;
    }
  }

  function abortFailure(signal: AbortSignal, startedAt: number): AcpLlmError {
    const kind = abortEndKind(signal.reason);
    return new AcpLlmError({ kind, backend, message: acpLlmErrorMessage(profile, kind, { ms: pool().now() - startedAt }) });
  }

  /** Wire the per-call hooks of a turn: permission answers, steering. Returns the undo. */
  function hookCall(turn: LiveTurn, opts: LLMOpts, startedAt: number): () => void {
    const metrics = (): AcpCallMetrics => turn.view.metrics;
    turn.lease.setPermissionHandler((req: AcpPermissionApprovalRequest) => {
      metrics().permissionAsked++;
      const label = toolLabelOf({ title: req.title }, req.toolCallMeta);
      // Our own MCP tools are allowed; every vendor tool is refused (a plain LLM call never needs them).
      if ((label && turn.ourLabels.has(label)) || turn.ourLabels.hasCall(mcpCallOf(req.rawInput))) return true;
      metrics().permissionDenied++;
      debug.log('llm.acp', 'permission-refused', {
        backend,
        worker: turn.lease.worker,
        kind: req.kind ?? null,
        title: redactAcpReasonText(req.title).slice(0, 80),
        reason: redactAcpReasonText(`permission-refused: ${req.kind ?? 'tool'} ${req.title}`).slice(0, 120),
        waitMs: Math.max(0, turn.pool.now() - startedAt),
      }, { level: 'warn' });
      return false;
    });
    const undo: Array<() => void> = [() => turn.lease.setPermissionHandler(undefined)];
    turn.abortError = undefined;
    const onAbort = (): void => {
      if (turn.promptInFlight) void turn.lease.agent.cancel(turn.sessionId).catch(() => { /* gone */ });
      // ACP-ABORT-HONOR: a budget that ran out is a timeout, not the caller's cancel.
      turn.abortError = abortFailure(opts.signal!, startedAt);
      turn.channel.push({ kind: 'error', error: turn.abortError });
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      opts.signal.addEventListener('abort', onAbort, { once: true });
      undo.push(() => opts.signal?.removeEventListener('abort', onAbort));
    }
    const sid = opts.sessionId;
    if (sid) {
      turn.elnSessionId = sid;
      steerable.set(sid, { pool: turn.pool, agent: turn.lease.agent, sessionId: turn.sessionId });
      // Urgent input goes into the running answer when the peer takes steering (the tool loop then leaves the stream alone).
      if (opts.drainPendingUserInput && steeringSupported(turn.pool)) {
        const drain = opts.drainPendingUserInput;
        undo.push(onUrgentSteer(sid, () => { void deliverUrgent(turn, drain); }));
      }
    }
    return () => { for (const u of undo.splice(0)) u(); };
  }

  async function deliverUrgent(turn: LiveTurn, drain: NonNullable<LLMOpts['drainPendingUserInput']>): Promise<void> {
    const pending = drain();
    if (!pending.length) return;
    const { buildInterjectionContent } = await import('../../chat/interjection.js');
    const content = buildInterjectionContent(pending, 'mid-turn');
    const text = !content ? '' : typeof content === 'string' ? content : content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');
    if (!text.trim()) return;
    let outcome = 'not-running';
    if (turn.promptInFlight) {
      try {
        // `urgency: 'urgent'` — a v1 peer behind the shim cancels and resends in the same session; a v2 peer inserts.
        const r = await turn.lease.agent.extRequest(ACP_STEERING_METHOD, {
          sessionId: turn.sessionId, prompt: [{ type: 'text', text }], _meta: { steering: { idleBehavior: 'promptRequired', urgency: 'urgent' } },
        });
        outcome = r?.outcome === 'injected' ? 'injected' : 'not-running';
      } catch (error) { outcome = `failed: ${(error as Error).message}`; }
    }
    if (outcome === 'injected') turn.view.metrics.steered++;
    // Never lose drained input: what could not be injected is sent as the next prompt of the same session.
    else turn.undelivered.push(text);
    debug.log('llm.acp', 'steer', { backend, outcome, chars: text.length });
  }

  async function* streamChat(messages: LLMMessage[], opts: LLMOpts = {}): AsyncGenerator<LLMStreamEvent, void, unknown> {
    const p = pool();
    const now = () => p.now();
    const answerMs = opts.streamTotalTimeoutMs ?? p.policy.answerMs;
    const startedAt = now();
    const deadlineAt = startedAt + answerMs;
    const metrics: AcpCallMetrics = {
      backend, model: opts.model ?? null, worker: null, warmProcess: false, warmSession: false, openMs: 0, totalMs: 0, prompts: 0,
      agentToolCalls: 0, permissionAsked: 0, permissionDenied: 0, emulatedToolCalls: 0, nativeToolCalls: 0,
      tools: 'none', session: 'fresh', steered: 0, stopReason: null, attempts: 0, effort: null,
    };
    const cooling = p.coolingDown();
    if (cooling) {
      const reason = redactAcpReasonText(cooling.raw || cooling.message || cooling.kind);
      debug.log('llm.acp', 'call-failed', {
        ...metrics,
        waitMs: 0,
        reason,
        kind: cooling.kind,
        status: cooling.status,
        raw: redactAcpReasonText(cooling.raw).slice(0, 200),
      }, { level: 'error' });
      p.recordFailureBurst(reason);
      deps.onMetrics?.(metrics);
      throw cooling;
    }
    let yielded = false;
    const onYield = (): void => { yielded = true; };
    let resumed = takeParked(backend, messages);
    // DIR-ACP-HYDRATE-REOPEN — the agent read our MCP tool list once, when its session opened (listChanged:false). A tool the
    // caller added since (ToolSearch hydration: update_plan · Edit) never reaches that session: the parked turn would go on
    // without it and the model hunted for it with Bash/Grep (DIRECTOR 12-18 22:09Z ×4). Give the turn up and continue on a
    // session opened with the grown list — the transcript carries the ToolSearch result.
    if (resumed?.turn.route && resumed.turn.transport) {
      const served = new Set(resumed.turn.route.tools.map((t) => t.name));
      const added = withAcpMcpToolAliases(opts.tools ?? []).filter((t) => !served.has(t.name)).map((t) => t.name);
      if (added.length && opts.toolChoice !== 'none') {
        endParked(resumed.turn, 'parked-tools-grew', 'The tool list grew; the conversation continues on a session that has the new tools.');
        debug.log('llm.acp', 'tools-grew-reopen', { backend, added: added.slice(0, 16), sessionId: resumed.turn.sessionId });
        resumed = null;
      }
    }
    // A new call of the same eln session that does not continue its parked turn means that turn is over (the caller went
    // on without it): free it now, not after toolResultWaitMs — a held worker made the next session wait 103 s (12-04 06:08Z).
    if (!resumed && opts.sessionId) {
      for (const stale of parkedOf(backend, opts.sessionId)) endParked(stale, 'parked-superseded', 'The conversation went on without this result.');
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      metrics.attempts = attempt;
      let turn: LiveTurn | undefined;
      let phase: 'handshake' | 'prompt' = 'handshake';
      let settled = false;
      let unhook: (() => void) | undefined;
      try {
        if (attempt === 1 && resumed) {
          // The caller brings the results of tools this turn asked for: answer them and keep reading the same turn.
          turn = resumed.turn;
          turn.view = { metrics, rejected: null };
          Object.assign(metrics, { model: turn.model ?? null, worker: turn.lease.worker, warmProcess: true, warmSession: true, session: 'parked', tools: turn.transport ?? 'none' });
          for (const [id, call] of turn.pending) {
            const r = resumed.results.get(id) ?? { text: 'The caller returned no result for this call.', isError: true };
            if (call.settled) {
              debug.log('llm.acp', 'mcp-result-write-failed', { backend, callId: id, sessionId: turn.sessionId }, { level: 'warn' });
            }
            call.answer(r);
          }
          turn.pending.clear();
          // Input the caller added after the results reaches the same session as its next prompt.
          if (resumed.after.length) {
            turn.undelivered.push(...resumed.after);
            debug.log('llm.acp', 'parked-with-input', { backend, messages: resumed.after.length, chars: resumed.after.join('').length });
          }
          turn.route!.onCall = (call) => turn!.channel.push({ kind: 'tool', call });
          phase = 'prompt';
          unhook = hookCall(turn, opts, startedAt);
        } else {
          turn = await openTurn(p, messages, opts, metrics, attempt);
          opts.onResolvedProvider?.(`acp:${backend}`, turn.model ?? `${backend}:default`);
          if (turn.model) opts.onAnswerSession?.(`acp:${backend}`, turn.model, turn.sessionId);
          metrics.openMs = now() - startedAt;
          phase = 'prompt';
          unhook = hookCall(turn, opts, startedAt);
          startPrompt(turn, turn.mapped.blocks);
        }
        const live = turn.mapped.contract === null;
        // Only a turn a person reads as it comes (LLMOpts.personReads) hears it: a mission's or a relay's answer is read by a program.
        const personListening = opts.personReads === true && Boolean(opts.sessionId) && !opts.responseFormat && !process.env.ELANOUS_MISSION_ID?.trim();
        let notice = '';
        if (!resumed && live && turn.fallbackNotice && personListening && !notifiedModelMismatch.has(`${opts.sessionId} ${turn.fallbackNotice.requested}`)) {
          notifiedModelMismatch.add(`${opts.sessionId} ${turn.fallbackNotice.requested}`);
          yielded = true;
          notice = `${modelNotOfferedNotice(turn.fallbackNotice.requested, turn.fallbackNotice.actualName, lastUserText(messages))}\n\n`;
          yield { type: 'text', delta: notice };
        }
        let outcome = yield* drive(turn, live, deadlineAt, answerMs, onYield);
        // agy: a refused tool permission ends the turn with no text — ask once for the answer.
        // With tools of ours it is told which those are, and may be told again when it goes for a vendor tool once more.
        const ours = turn.transport ? turn.route?.tools.map((t) => t.name) ?? [] : [];
        for (let asked = 0, denied = 0; outcome.kind === 'done' && profile.reaskAfterEmptyDeny && !turn.text.trim()
          && metrics.permissionDenied > denied && asked < (ours.length ? DENY_REASKS : 1); asked++) {
          denied = metrics.permissionDenied;
          debug.log('llm.acp', 'reask-after-deny', {
            backend,
            worker: turn.lease.worker,
            denied,
            tools: ours.length,
            reason: `reask-after-deny: ${denied} tool(s) denied`,
            waitMs: Math.max(0, now() - startedAt),
          }, { level: 'warn' });
          startPrompt(turn, [{ type: 'text', text: ours.length ? afterDenyWithTools(ours) : AGY_AFTER_DENY + (turn.mapped.contract ? '\n\nUse the reply format given before.' : '') }]);
          outcome = yield* drive(turn, live, deadlineAt, answerMs, onYield);
        }
        // Native tools with toolChoice required/forced: one reminder when the answer called nothing.
        if (outcome.kind === 'done' && turn.mapped.mustCall && turn.toolCallsMade === 0 && metrics.prompts < 3) {
          const name = turn.mapped.mustCall;
          startPrompt(turn, [{ type: 'text', text: name === '*' ? 'You must call one of your tools now.' : `You must call the "${name}" tool now.` }]);
          outcome = yield* drive(turn, live, deadlineAt, answerMs, onYield);
        }
        // Input that could not be injected while the answer ran: the next prompt of the same session.
        while (outcome.kind === 'done' && turn.undelivered.length) {
          startPrompt(turn, [{ type: 'text', text: turn.undelivered.splice(0).join('\n\n') }]);
          outcome = yield* drive(turn, live, deadlineAt, answerMs, onYield);
        }
        const limited = turn.view.rejected;
        if (limited) {
          throw new AcpLlmError({ kind: 'quota', backend, raw: 'subscription window reported status rejected', ...(limited.resetAt ? { resetAt: limited.resetAt } : {}),
            message: acpLlmErrorMessage(profile, 'quota', limited.resetAt ? { resetAt: limited.resetAt } : {}) });
        }
        if (outcome.kind === 'tools') {
          // Park first: a consumer that stops reading at `finish` must not end the waiting turn.
          for (const call of outcome.calls) { turn.pending.set(call.id, call); turn.toolCallsMade++; metrics.nativeToolCalls++; }
          unhook();
          park(turn);
          settled = true;
          metrics.totalMs = now() - startedAt;
          debug.log('llm.acp', 'call', { ...metrics, firstToolMs: outcome.calls[0]!.receivedAt - startedAt });
          deps.onMetrics?.(metrics);
          yielded = true;
          for (const call of outcome.calls) yield { type: 'tool_call', id: call.id, name: call.name, args: call.args };
          yield { type: 'finish', reason: 'tool_calls' };
          return;
        }
        metrics.stopReason = outcome.stopReason;
        let final = { text: turn.text, stopReason: outcome.stopReason, usage: outcome.usage };
        let parsed: ParsedReply = { kind: 'text', text: final.text };
        const contract = turn.mapped.contract;
        if (contract) {
          try { parsed = parseContractReply(contract, final.text); }
          catch (first) {
            debug.log('llm.acp', 'contract-reask', {
              backend,
              worker: turn.lease.worker,
              reason: redactAcpReasonText((first as Error).message),
              waitMs: Math.max(0, now() - startedAt),
            }, { level: 'warn' });
            startPrompt(turn, [{ type: 'text', text: reaskText((first as Error).message) }]);
            const again = yield* drive(turn, false, deadlineAt, answerMs, onYield);
            if (again.kind !== 'done') throw new AcpLlmError({ kind: 'schema_invalid', backend, raw: 'tool call during a JSON re-ask', message: acpLlmErrorMessage(profile, 'schema_invalid') });
            try { parsed = parseContractReply(contract, turn.text); final = { text: turn.text, stopReason: again.stopReason, usage: again.usage }; }
            catch (second) {
              throw new AcpLlmError({ kind: 'schema_invalid', backend, raw: `${(second as Error).message} · reply: ${turn.text.slice(0, 300)}`, message: acpLlmErrorMessage(profile, 'schema_invalid') });
            }
          }
        }
        const tail: LLMStreamEvent[] = [];
        if (contract && parsed.kind === 'text') tail.push({ type: 'text', delta: parsed.text });
        if (parsed.kind === 'tool_calls') {
          for (const call of parsed.calls) {
            metrics.emulatedToolCalls++;
            tail.push({ type: 'tool_call', id: `acp_${randomUUID().slice(0, 12)}`, name: call.name, args: call.args });
          }
        }
        const read = readPromptUsage(final.usage, turn.model, final.stopReason);
        // ACP-PARITY-CACHE-FIELD: tag the brain (`acp:claude` · `acp:agy`) so `chat.cache.turn` and /cache name it, as a native turn does.
        const usage = read ? { provider: `acp:${profile.id}` as const, ...read } : undefined;
        // The stream's usage event is the report (streamLLM hands it to onUsage, as for every native provider) — calling onUsage here too counted it twice.
        if (usage) tail.push({ type: 'usage', usage });
        tail.push({ type: 'finish', reason: parsed.kind === 'tool_calls' ? 'tool_calls' : acpFinishReason(final.stopReason) });
        unhook();
        // The conversation as it stands now (an emulated tool contract is not a conversation the session can go on with).
        // The line about the model is in the answer the caller keeps: without it here, the next turn would not find this session.
        const remember = contract?.kind === 'tools' ? undefined : [...messages, { role: 'assistant' as const, content: notice + (parsed.kind === 'text' ? parsed.text : '') }];
        // Free the worker before the last events: a consumer that stops reading at `finish` leaves nothing held.
        finishTurn(turn, { healthy: true, ...(remember ? { remember } : {}), prewarm: !turn.route && metrics.session === 'fresh' });
        settled = true;
        metrics.totalMs = now() - startedAt;
        debug.log('llm.acp', 'call', { ...metrics });
        if (parsed.kind === 'text' && parsed.text.trim() && final.stopReason === 'end_turn' && !opts.signal?.aborted) {
          const response: AcpResponseComplete = {
            provider: `${backend}-acp`,
            seat: tuiSeat() ?? null,
            sessionId: opts.sessionId ?? null,
            model: turn.model ?? null,
            stopReason: final.stopReason,
            durationMs: metrics.totalMs,
            textChars: parsed.text.length,
          };
          debug.log('llm.response.complete', 'stream done', response);
        }
        deps.onMetrics?.(metrics);
        yielded = true;
        for (const ev of tail) yield ev;
        return;
      } catch (error) {
        unhook?.();
        const failure = opts.signal?.aborted ? abortFailure(opts.signal, startedAt)
          : classifyAcpLlmError(profile, error, phase, { timeoutMs: phase === 'handshake' ? p.policy.startProbeMs : answerMs });
        if (turn) {
          const processDied = !turn.lease.agent.alive;
          // Keep the process only when it is fine and will be asked again soon (a route-away kind frees it while cooling down).
          const keep = !processDied && !failure.routeAway && !['crash', 'protocol', 'timeout'].includes(failure.kind);
          for (const call of turn.pending.values()) call.answer({ text: 'The call failed.', isError: true });
          turn.pending.clear();
          releaseAfterCancel(turn, keep);
        }
        settled = true;
        metrics.totalMs = Math.max(0, now() - startedAt);
        if (metrics.openMs === 0) metrics.openMs = metrics.totalMs;
        const reason = redactAcpReasonText(failure.raw || failure.message || failure.kind);
        debug.log('llm.acp', 'call-failed', {
          ...metrics,
          waitMs: metrics.openMs,
          reason,
          kind: failure.kind,
          status: failure.status,
          raw: redactAcpReasonText(failure.raw).slice(0, 200),
        }, { level: 'error' });
        p.recordFailureBurst(reason);
        // A process that died before any output is restarted once (the second attempt spawns a fresh worker and re-sends the transcript).
        if (failure.kind === 'crash' && !yielded && attempt === 1) continue;
        p.coolDown(failure);
        deps.onMetrics?.(metrics);
        throw failure;
      } finally {
        // The consumer stopped reading mid-answer (generator return): stop the turn and free the worker.
        if (!settled && turn) {
          unhook?.();
          void turn.lease.agent.cancel(turn.sessionId).catch(() => { /* gone */ });
          for (const call of turn.pending.values()) call.answer({ text: 'The call was stopped.', isError: true });
          turn.pending.clear();
          releaseAfterCancel(turn, true);
        }
      }
    }
  }

  return {
    name: `acp:${backend}`,
    defaultModel: `${backend}:`,
    available: () => installed() && pool().coolingDown() === null,
    steersInPlace: () => steeringSupported(pool()),
    streamChat,
    async *chat(messages, opts) {
      for await (const event of streamChat(messages, opts)) if (event.type === 'text') yield event.delta;
    },
  };
}
