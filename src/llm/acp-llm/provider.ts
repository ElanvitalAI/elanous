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
import { tmpdir } from 'node:os';
import { firstAgyBinCandidate } from '../../acp/agy-bin-policy.js';
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../../llm/types.js';
import { debug, redactSecretText } from '../../debug/log.js';
import { tuiSeat } from '../../tui/slash/model.js';
import type { AcpPermissionApprovalRequest } from '../../acp/client.js';
import { abortEndKind } from '../../acp/turn-budget.js';
import { onUrgentSteer } from '../../session/urgent-steer.js';
import { ACP_LLM_BACKENDS, acpBackendInstalled, buildSessionMeta, effortOptionValue, mcpToolMatcher, modelWithEffort, parseAcpModelRef, type AcpLlmBackendId, type AcpLlmBackendProfile, type McpToolMatcher, type SubscriptionWindow } from './backends.js';
import { conversationKey, splitForContinuation } from './conversation.js';
import { AcpLlmError, acpLlmErrorMessage, classifyAcpLlmError } from './errors.js';
import { ACP_LLM_MCP_SERVER_NAME, acpLlmMcpBridge, type BridgeRoute, type BridgeToolCall, type McpTransport } from './mcp-bridge.js';
import { AcpLlmPool, openingStep, type Lease, type PoolAgent, type PoolDeps } from './pool.js';
import { mapMessagesToAcpPrompt, parseContractReply, reaskText, type AcpPromptBlock, type MappedAcpPrompt, type ParsedReply, type PeerPromptCaps } from './prompt.js';
import { ACP_STEERING_METHOD, mcpCallOf, rateLimitRejected, readPromptUsage, readSessionUpdate, toolLabelOf } from './protocol.js';

const AGY_AFTER_DENY = 'Tools are not available in this conversation. Reply now with your answer, using only the text you were given.';

const pools = new Map<AcpLlmBackendId, AcpLlmPool>();

/** The process-wide pool for a backend (tests pass their own deps through `acpLlmPoolFor`). */
export function acpLlmPoolFor(backend: AcpLlmBackendId, deps?: PoolDeps): AcpLlmPool {
  let pool = pools.get(backend);
  if (!pool || deps) {
    pool = new AcpLlmPool(ACP_LLM_BACKENDS[backend], deps);
    pools.set(backend, pool);
  }
  return pool;
}

export async function disposeAcpLlmPools(): Promise<void> {
  const all = [...pools.values()];
  pools.clear();
  await Promise.all(all.map((p) => p.dispose()));
}

/** Per-call measurements (also logged as `llm.acp call`). */
export interface AcpCallMetrics {
  backend: string;
  model: string | null;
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
  backend: AcpLlmBackendId;
  profile: AcpLlmBackendProfile;
  pool: AcpLlmPool;
  lease: Lease;
  sessionId: string;
  meta: Record<string, unknown>;
  model: string | undefined;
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

function peerCaps(agent: PoolAgent): PeerPromptCaps {
  const p = agent.getCapabilities()?.prompt;
  return { image: p?.image === true, audio: p?.audio === true, embeddedContext: p?.embeddedContext === true };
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

/** Transport for our MCP server on this peer: the backend's preference filtered by what the peer takes; null = emulate. */
export function pickMcpTransport(profile: AcpLlmBackendProfile, agent: PoolAgent): McpTransport | null {
  const mcp = agent.getCapabilities()?.mcp;
  for (const t of profile.mcp.transports) {
    if (t === 'http' && mcp?.http === true) return 'http';
    // stdio: the relay is a TypeScript file this runtime (bun) runs directly.
    if (t === 'stdio' && typeof process.versions.bun === 'string') return 'stdio';
  }
  return null;
}

function initMeta(pool: AcpLlmPool): Record<string, unknown> {
  const m = pool.initialize?._meta;
  return m && typeof m === 'object' ? m as Record<string, unknown> : {};
}

function steeringSupported(pool: AcpLlmPool): boolean {
  const s = initMeta(pool).steering;
  return !!s && typeof s === 'object' && (s as Record<string, unknown>).supported === true;
}

function goalMethod(pool: AcpLlmPool): string | null {
  const g = initMeta(pool).goal;
  const m = g && typeof g === 'object' ? (g as Record<string, unknown>).controlMethod : undefined;
  return typeof m === 'string' ? m : null;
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
      const item = await turn.channel.next(deadlineAt - Date.now());
      if (turn.abortError) throw turn.abortError;
      if (!item) timedOut();
      if (item!.kind === 'text') {
        turn.text += item!.delta;
        if (live) { onYield(); yield { type: 'text', delta: item!.delta }; }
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

  function endParked(turn: LiveTurn, event: 'tool-wait-expired' | 'parked-superseded' | 'relay-session-closed', reason: string): void {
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
        sessionId: turn.sessionId, worker: turn.lease.worker, toolsKey: turn.toolsKey, route: turn.route, meta: turn.meta,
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
    metrics.warmProcess = lease.warmProcess;
    let route: BridgeRoute | null = null;
    try {
      const wantsTools = !!opts.tools?.length && opts.toolChoice !== 'none';
      let transport = wantsTools ? pickMcpTransport(profile, lease.agent) : null;
      metrics.tools = !wantsTools ? 'none' : transport ?? 'emulated';
      let toolsKey = transport ? toolsKeyOf(opts) : '';
      const system = mapMessagesToAcpPrompt(messages.filter((m) => m.role === 'system')).system;
      let meta = buildSessionMeta(profile, system, transport ? ACP_LLM_MCP_SERVER_NAME : undefined);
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
      if (conv && conv.toolsKey === toolsKey) {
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
      let model: string | undefined = parseAcpModelRef(opts.model)?.backend === backend ? parseAcpModelRef(opts.model)!.model : undefined;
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
            meta = buildSessionMeta(profile, system, undefined);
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
          if (tries >= 1) {
            // Twice in a row: the tools go as the JSON reply contract on a session without MCP — slower, never toolless.
            transport = null; toolsKey = ''; metrics.tools = 'emulated';
            meta = buildSessionMeta(profile, system, undefined);
            debug.log('llm.acp', 'mcp-tools-emulated', { backend, reattach: metrics.toolsReattached ?? 0 }, { level: 'warn' });
          }
          continue;
        }
        if (metrics.toolsReattached) debug.log('llm.acp', 'mcp-tools-reattached', { backend, sessionId: opened.sessionId, reattach: metrics.toolsReattached });
        sessionId = opened.sessionId;
        metrics.warmSession = opened.warmSession;
      }
      if (!sessionId) throw new Error('ACP session was not opened'); // the loop above exits only with one
      if (!continued) {
        if (model) {
          const picked = await opening(() => lease.agent.selectSessionModel(sessionId!, model!));
          if (!picked) debug.log('llm.acp', 'model-not-offered', { backend, requested: model }, { level: 'warn' });
          else model = picked.modelId;
        } else model = lease.agent.getSessionModels(sessionId)?.currentModelId;
      } else {
        metrics.warmSession = true;
        // An existing session keeps the model it has unless the caller names another one it offers.
        if (model) { const picked = await opening(() => lease.agent.selectSessionModel(sessionId!, model!)); if (picked) model = picked.modelId; }
      }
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
      const ourLabels = mcpToolMatcher(profile, ACP_LLM_MCP_SERVER_NAME, (transport ? opts.tools! : []).map((t) => t.name));
      return {
        backend, profile, pool: p, lease, sessionId, meta, model, route, transport, toolsKey, mapped,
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
    return new AcpLlmError({ kind, backend, message: acpLlmErrorMessage(profile, kind, { ms: Date.now() - startedAt }) });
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
      debug.log('llm.acp', 'permission-refused', { backend, kind: req.kind ?? null, title: req.title.slice(0, 80) });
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
    const cooling = p.coolingDown();
    if (cooling) throw cooling;
    const answerMs = opts.streamTotalTimeoutMs ?? p.policy.answerMs;
    const startedAt = Date.now();
    const deadlineAt = startedAt + answerMs;
    const metrics: AcpCallMetrics = {
      backend, model: null, warmProcess: false, warmSession: false, openMs: 0, totalMs: 0, prompts: 0,
      agentToolCalls: 0, permissionAsked: 0, permissionDenied: 0, emulatedToolCalls: 0, nativeToolCalls: 0,
      tools: 'none', session: 'fresh', steered: 0, stopReason: null, attempts: 0, effort: null,
    };
    let yielded = false;
    const onYield = (): void => { yielded = true; };
    const resumed = takeParked(backend, messages);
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
          Object.assign(metrics, { model: turn.model ?? null, warmProcess: true, warmSession: true, session: 'parked', tools: turn.transport ?? 'none' });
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
          metrics.openMs = Date.now() - startedAt;
          phase = 'prompt';
          unhook = hookCall(turn, opts, startedAt);
          startPrompt(turn, turn.mapped.blocks);
        }
        const live = turn.mapped.contract === null;
        let outcome = yield* drive(turn, live, deadlineAt, answerMs, onYield);
        // agy: a refused tool permission ends the turn with no text — ask once for the answer.
        if (outcome.kind === 'done' && profile.reaskAfterEmptyDeny && !turn.text.trim() && metrics.permissionDenied > 0) {
          debug.log('llm.acp', 'reask-after-deny', { backend, denied: metrics.permissionDenied });
          startPrompt(turn, [{ type: 'text', text: AGY_AFTER_DENY + (turn.mapped.contract ? '\n\nUse the reply format given before.' : '') }]);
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
          metrics.totalMs = Date.now() - startedAt;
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
            debug.log('llm.acp', 'contract-reask', { backend, reason: (first as Error).message });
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
        const remember = contract?.kind === 'tools' ? undefined : [...messages, { role: 'assistant' as const, content: parsed.kind === 'text' ? parsed.text : '' }];
        // Free the worker before the last events: a consumer that stops reading at `finish` leaves nothing held.
        finishTurn(turn, { healthy: true, ...(remember ? { remember } : {}), prewarm: !turn.route && metrics.session === 'fresh' });
        settled = true;
        metrics.totalMs = Date.now() - startedAt;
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
        metrics.totalMs = Date.now() - startedAt;
        debug.log('llm.acp', 'call-failed', { ...metrics, kind: failure.kind, status: failure.status, raw: failure.raw.slice(0, 200) }, { level: 'error' });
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

/** What this route can do — read from the backend's own `initialize` answer when a worker has started (null fields = not known yet). */
export interface AcpLlmCapabilities {
  route: string;
  billing: 'subscription';
  protocolVersion: number | null;
  streaming: true;
  /** Native = our tools served over MCP on this transport (null = not known yet / not possible); emulation is the fallback. */
  tools: { native: McpTransport | null; fallback: 'emulated-json' };
  structuredOutput: 'emulated-json';
  systemPrompt: 'replace' | 'append';
  vendorToolsOff: 'native' | 'deny';
  warmPool: { maxWorkers: number; memoryCapMb: number };
  images: boolean | null;
  audio: boolean | null;
  embeddedContext: boolean | null;
  session: { load: boolean | null; resume: boolean | null; fork: boolean | null; close: boolean | null };
  /** How the next turn of a conversation is had, best first (the open session itself is always tried first). */
  continuation: Array<'same-session' | 'resume' | 'load' | 'fork' | 'transcript'>;
  /** Urgent input injected into a running answer (`_session/steering`) · goal set/clear (`_session/goal`). Entry point: `acpLlmSteer`. */
  steering: boolean | null;
  goal: boolean | null;
  mcp: { http: boolean | null; sse: boolean | null };
  authMethods: string[] | null;
  /** Vendor extensions advertised in initialize `_meta` (e.g. claude: steering, promptQueueing, goal). */
  extensions: string[];
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
}

export function acpLlmCapabilities(backend: AcpLlmBackendId, pool: AcpLlmPool = acpLlmPoolFor(backend)): AcpLlmCapabilities {
  const profile = ACP_LLM_BACKENDS[backend];
  const init = pool.initialize;
  const caps = rec(init?.agentCapabilities);
  const prompt = rec(caps?.promptCapabilities);
  const sess = rec(caps?.sessionCapabilities);
  const mcp = rec(caps?.mcpCapabilities);
  const known = init !== null;
  const has = (o: Record<string, unknown> | undefined, k: string): boolean | null => (known ? o?.[k] != null && o?.[k] !== false : null);
  const extensions = [
    ...Object.keys(rec(init?._meta) ?? {}),
    ...Object.keys(rec(caps?._meta) ?? {}).flatMap((k) => (k === 'claudeCode' ? Object.keys(rec(rec(caps?._meta)?.claudeCode) ?? {}) : [k])),
  ].sort();
  return {
    route: `acp:${backend}`,
    billing: 'subscription',
    protocolVersion: typeof init?.protocolVersion === 'number' ? init.protocolVersion : null,
    streaming: true,
    tools: { native: known ? (profile.mcp.transports.find((t) => (t === 'http' ? mcp?.http === true : typeof process.versions.bun === 'string')) ?? null) : null, fallback: 'emulated-json' },
    structuredOutput: 'emulated-json',
    systemPrompt: profile.systemPrompt.mode,
    vendorToolsOff: profile.toolsOff,
    warmPool: { maxWorkers: pool.policy.maxWorkers, memoryCapMb: pool.policy.memoryCapMb },
    images: known ? prompt?.image === true : null,
    audio: known ? prompt?.audio === true : null,
    embeddedContext: known ? prompt?.embeddedContext === true : null,
    session: { load: known ? caps?.loadSession === true : null, resume: has(sess, 'resume'), fork: has(sess, 'fork'), close: has(sess, 'close') },
    continuation: [
      'same-session',
      ...(has(sess, 'resume') ? ['resume' as const] : []),
      ...(known && caps?.loadSession === true ? ['load' as const] : []),
      ...(has(sess, 'fork') ? ['fork' as const] : []),
      'transcript',
    ],
    steering: known ? steeringSupported(pool) : null,
    goal: known ? goalMethod(pool) !== null : null,
    mcp: { http: known ? mcp?.http === true : null, sse: known ? mcp?.sse === true : null },
    authMethods: known && Array.isArray(init?.authMethods) ? (init.authMethods as Array<{ id?: unknown }>).map((m) => String(m.id)) : null,
    extensions,
  };
}

/** Subscription windows of one backend, read from the vendor CLI's own status command (`agy -p /usage` · `claude -p /usage` — not a model call).
 *  Read only: polling, forecasting and allocation belong to the guardian (SUB-QUOTA-SENSE). */
export async function readAcpSubscriptionUsage(
  backend: AcpLlmBackendId,
  deps: { run?: (command: string, args: readonly string[]) => Promise<string>; now?: () => Date; timeoutMs?: number; command?: string } = {},
): Promise<{ backend: AcpLlmBackendId; pools: SubscriptionWindow[]; raw: string }> {
  const profile = ACP_LLM_BACKENDS[backend];
  const run = deps.run ?? (async (command: string, args: readonly string[]) => {
    const { execFile } = await import('node:child_process');
    const { agyBackend, claudeBackend } = await import('../../agent-mission/backends.js');
    const env = { ...process.env };
    // Subscription view only: an API key in the env would make the CLI report API billing instead.
    for (const key of [...(agyBackend.scrubEnv ?? []), ...(claudeBackend.scrubEnv ?? [])]) delete env[key];
    return await new Promise<string>((resolve, reject) => {
      execFile(command, [...args], { env, cwd: tmpdir(), timeout: deps.timeoutMs ?? 60_000, killSignal: 'SIGKILL', maxBuffer: 1 << 20 }, (error, stdout) => {
        // A killed (timed-out) probe fails even with partial output — a cut-off table must not read as usage.
        if (error && (!stdout || error.killed || error.signal)) reject(error); else resolve(String(stdout));
      });
    });
  });
  // agy: the vendor build first (a Gatekeeper-held brew copy on PATH would hang the probe — AGY-BIN-GATEKEEPER).
  const command = deps.command ?? (backend === 'agy' ? firstAgyBinCandidate() ?? profile.usage.command : profile.usage.command);
  const raw = await run(command, profile.usage.args);
  return { backend, pools: profile.usage.parse(raw, (deps.now ?? (() => new Date()))()), raw: redactSecretText(raw).slice(0, 4000) };
}
