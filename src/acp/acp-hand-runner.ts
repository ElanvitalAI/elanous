// One ACP hand turn: spawn → initialize → session/new(cwd) → session/prompt →
// hand contract events (acp-hand-event-adapter) → stop. Reuses the shared
// AcpAgent client; a hand differs only by its backend spec. First hand = agy
// (Google Antigravity CLI · `agy acp` · personal subscription login ·
// 12-01 decision «agy 는 자동 손» — HAND-CONTRACT §2a; auto-approval with the
// destructive list refused · never a commander seat).
// HAND-ADAPTER-ACP: the runner offers ACP v2 (SDK draft) and falls back to v1,
// and checks every peer frame through acp-hand-wire (spec strict — a missing
// required field fails the turn with class `protocol`, unknown fields are ignored).
import { agyBinPolicy } from './agy-bin-policy.js';
import { AcpAgent, type AcpAgentOpts } from './client.js';
import type { AcpBackendSpec } from './backend-registry.js';
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { AcpHandEventAdapter, AcpProtocolViolationError, decideHandPermission, pickHandUsage, type HandEventSink, type HandFailure, type HandPermissionDecision, type HandPermissionRequest } from './acp-hand-event-adapter.js';
import { AcpHandWire } from './acp-hand-wire.js';
import { debug } from '../debug/log.js';
import { agyGroupOf } from '../kit/resource-facts/llm-agy-group.js';
import { readLlmPackRaw } from '../kit/resource-facts/llm-pack-reader.js';
import { HandLoopDetector } from './hand-loop-detect.js';
import { loadHandTurnLimits, noteAcpUpdate, startHandTurnClock, systemHandTurnClock, type HandTurnClock, type HandTurnClockHandle, type HandTurnEndReason, type HandTurnSummary } from './hand-turn-clock.js';

/** `agy acp` — standard ACP over stdio. Not added to ACP_BACKENDS: this is a
 *  mission hand, not a chat-selectable agent. Billing env (GEMINI_API_KEY …)
 *  is scrubbed by the shared client under id `agy` so the subscription login is used. */
export const AGY_ACP_HAND_SPEC: AcpBackendSpec = {
  id: 'agy',
  label: 'Google Antigravity CLI (agy acp)',
  command: 'agy',
  args: ['acp'],
  npmPackage: '',
  npmVersion: '1.5.20+',
  transport: 'acp',
  extraBinCandidates: [...agyBinPolicy().candidates],
  // agy 1.5.22 answers protocolVersion 1 when offered 2 (captured 12-03) — v2 is used the day it answers 2.
  protocolVersions: [2, 1],
  // ACP-V1-PEER-V2-SHIM: `agy models` lists <model>-low/-medium/-high/-xhigh ids · `agy usage` exits 1
  // with «Please sign in …» when signed out (captured 12-03, agy 1.5.22).
  effortSuffixes: ['low', 'medium', 'high', 'xhigh'],
  // Re-checked at a prompt start at most every 15 min (and after any failed prompt).
  authStatus: { args: ['usage'], signedOutPattern: 'sign in', recheckMs: 15 * 60_000, probeMs: 45_000 },
};

/** Offered protocol versions, highest first: ACP v2 (the pinned SDK's draft
 *  `experimental/v2`) then v1. HAND-CONTRACT §2 ③ «v2 실패 시 v1 폴백». */
export const ACP_HAND_PROTOCOL_VERSIONS: readonly number[] = [2, 1];

export interface AcpHandTurnOpts {
  spec: AcpBackendSpec;
  /** Cell worktree — ACP session cwd. */
  cwd: string;
  prompt: string;
  emit: HandEventSink;
  env?: Record<string, string>;
  model?: string;
  /** Code tasks must show tool activity before end_turn counts as success. */
  requireTools?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  handshakeTimeoutMs?: number;
  /** Permission policy for this turn (default: the hand policy — destructive refused). A text-only caller passes a read-only one. */
  permission?: (req: HandPermissionRequest) => HandPermissionDecision;
  /** Protocol versions to offer (default ACP_HAND_PROTOCOL_VERSIONS). */
  protocolVersions?: readonly number[];
  createAgent?: (opts: AcpAgentOpts) => Pick<AcpAgent, 'start' | 'newSession' | 'selectSessionModel' | 'prompt' | 'cancel' | 'stop'> & Partial<Pick<AcpAgent, 'getSessionModels' | 'gone'>>;
  now?: () => Date;
  clock?: HandTurnClock;
  /** The worktree made for this run: after a timeout cut a copy of what changed there is saved. Nowhere else. */
  ownFolder?: string;
  /** The turn works in `cwd`: file changes there are a sign of work. */
  watchFiles?: boolean;
  checkFileActivity?: (sinceMs: number) => boolean;
}

export interface AcpHandTurnResult {
  ok: boolean;
  text: string;
  sessionId?: string;
  stopReason?: string;
  usage?: unknown;
  context?: { used: number; size: number };
  allowed: number;
  denied: number;
  durationMs: number;
  endReason?: HandTurnEndReason;
  failure?: HandFailure;
  /** With `model`: the session model it resolved to (null = no match). */
  pickedModel?: string | null;
  /** Protocol version the peer answered at initialize (absent when the handshake never completed). */
  protocolVersion?: number;
}

const OBS = 'acp.hand';

type HandAgent = ReturnType<NonNullable<AcpHandTurnOpts['createAgent']>>;

/** A JSON-RPC error answer to `initialize` while offering v2 — the peer refuses
 *  the newer shape, so the runner reconnects offering v1 only. */
function refusedNewerProtocol(error: unknown, offered: readonly number[]): boolean {
  if (Math.max(...offered) < 2 || offered.length < 2) return false;
  if (error instanceof AcpProtocolViolationError) return false;
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'number' && code <= -32600 && code >= -32700;
}

export async function runAcpHandTurn(opts: AcpHandTurnOpts): Promise<AcpHandTurnResult> {
  opts.signal?.throwIfAborted();
  const clockNow = (): number => opts.clock ? opts.clock.now() : opts.now ? opts.now().getTime() : Date.now();
  const timerClock = opts.clock ?? systemHandTurnClock;
  const startedAt = clockNow();
  // agy asks every 2-3 seconds how its own background command stands: five times the same question ended 8 of 16 runs in 10 seconds (12-23)
  const detector = new HandLoopDetector({ now: clockNow, waitMs: loadHandTurnLimits().noProgressMs });
  let rejectLoop: (error: Error) => void = () => {};
  const loop = new Promise<never>((_, reject) => { rejectLoop = reject; });
  loop.catch(() => {});
  let loopDetected = false;
  // turn.started is a local lifecycle marker, emitted before the prompt RPC.
  // Only provider activity after prompting proves work actually began.
  let prompting = false;
  let providerStarted = false;
  let turnClock: HandTurnClockHandle | undefined;
  const markProviderStarted = () => {
    if (!prompting || providerStarted || adapter.ended) return;
    providerStarted = true;
    opts.emit('turn.provider_started', { hand: opts.spec.id });
  };
  const providerUpdate = (update: Record<string, unknown>) => {
    const kind = update.sessionUpdate;
    if (kind === 'agent_message_chunk' || kind === 'agent_message' || kind === 'agent_thought_chunk' || kind === 'agent_thought' || kind === 'tool_call' || kind === 'tool_call_update' || kind === 'tool_call_content_chunk' || kind === 'plan' || (kind === 'state_update' && (update.state === 'running' || update.state === 'requires_action'))) {
      markProviderStarted();
      noteAcpUpdate(turnClock, update);
    }
  };
  const adapter = new AcpHandEventAdapter((kind, payload) => {
    opts.emit(kind, payload);
    if (loopDetected || !payload || typeof payload !== 'object') return;
    const p = payload as Record<string, unknown>;
    const reason = kind === 'tool.updated' && p.started === true
      ? detector.tool(typeof p.title === 'string' ? p.title : '', p.inputFingerprint)
      : kind === 'message.delta' && typeof p.delta === 'string' ? detector.text(p.delta) : null;
    if (reason) {
      loopDetected = true;
      opts.emit('loop.detected', { hand: opts.spec.id, reason });
      rejectLoop(new Error(`ACP hand loop detected: ${reason}`));
      if (sessionId) void agent.cancel(sessionId).catch(() => {});
    }
  }, { hand: opts.spec.id });
  let allowed = 0;
  let denied = 0;
  let wire = new AcpHandWire();
  /** Rejects with the first protocol violation the wire check sees; every wait races it. */
  let violate: (error: Error) => void = () => { /* set below */ };
  const violation = new Promise<never>((_, reject) => { violate = reject; });
  violation.catch(() => { /* observed through the races */ });
  let resolveIdle: (end: { stopReason: string; usage?: unknown }) => void = () => { /* set below */ };
  const idle = new Promise<{ stopReason: string; usage?: unknown }>((resolve) => { resolveIdle = resolve; });
  const agentOpts = (versions: readonly number[]): AcpAgentOpts => ({
    backendId: opts.spec.id,
    backendSpec: opts.spec,
    env: { ...(process.env as Record<string, string>), ...opts.env },
    cwd: opts.cwd,
    protocolVersions: versions,
    onFrame: (direction, frame) => {
      if (direction === 'outgoing') { wire.outgoing(frame); return; }
      const verdict = wire.incoming(frame);
      if (verdict.violation) {
        debug.log(OBS, 'protocol-violation', { hand: opts.spec.id, version: wire.version, violation: verdict.violation }, { level: 'error' });
        violate(new AcpProtocolViolationError(verdict.violation));
        return;
      }
      if (verdict.update) {
        providerUpdate(verdict.update);
        adapter.update(verdict.update as unknown as SessionUpdate);
      }
      if (verdict.idle) resolveIdle(verdict.idle);
    },
    log: (message) => debug.log(OBS, 'agent-log', { hand: opts.spec.id, message }),
    permissionApprover: async (req) => {
      markProviderStarted();
      turnClock?.recordActivity();
      const id = adapter.requestOpened(req);
      const verdict = (opts.permission ?? decideHandPermission)(req);
      if (verdict.decision === 'allow') allowed++; else denied++;
      adapter.requestResolved(id, verdict);
      debug.log(OBS, 'permission', { hand: opts.spec.id, kind: req.kind ?? null, decision: verdict.decision, reason: verdict.reason });
      return verdict.decision === 'allow';
    },
  });
  const makeAgent = (versions: readonly number[]): HandAgent => {
    const o = agentOpts(versions);
    return opts.createAgent ? opts.createAgent(o) : new AcpAgent(o);
  };
  let versions = opts.protocolVersions ?? ACP_HAND_PROTOCOL_VERSIONS;
  let agent = makeAgent(versions);
  const handshakeMs = opts.handshakeTimeoutMs ?? 60_000;
  let rejectAbort: (reason: unknown) => void = () => {};
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  void aborted.catch(() => {});
  const onAbort = (): void => rejectAbort(opts.signal?.reason ?? new Error('ACP hand stopped'));
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const strict = <T>(step: Promise<T>): Promise<T> => Promise.race([step, violation, loop, aborted]);
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  const withinHandshake = <T>(step: Promise<T>): Promise<T> => Promise.race([strict(step), new Promise<never>((_, reject) => {
    handshakeTimer = timerClock.setTimeout(() => reject(new Error(`ACP handshake timeout (${handshakeMs}ms)`)), handshakeMs);
  })]).finally(() => { if (handshakeTimer) timerClock.clearTimeout(handshakeTimer); });
  let timedOut = false;
  let timeoutSummary: HandTurnSummary | undefined;
  let turnTimeout: ((reason: Exclude<HandTurnEndReason, 'completed'>, summary: HandTurnSummary) => void) | undefined;
  const turnTimedOut = new Promise<never>((_, reject) => {
    turnTimeout = (reason, summary) => reject(new Error(`ACP hand turn timeout (${reason}, ${summary.heldMs}ms)`));
  });
  turnTimedOut.catch(() => { /* observed through the races */ });
  let sessionId: string | undefined;
  /** The session model the requested `model` resolved to (null = no match · the agent's default answered). */
  let pickedModel: string | null | undefined;
  let protocolVersion: number | undefined;
  let pool: string | undefined;
  try {
    try {
      await withinHandshake(agent.start());
    } catch (error) {
      if (!refusedNewerProtocol(error, versions)) throw error;
      debug.log(OBS, 'protocol-fallback', { hand: opts.spec.id, from: Math.max(...versions), to: 1, message: (error as Error).message ?? null });
      try { await agent.stop(); } catch { /* the reconnect below owns the next child */ }
      versions = [1];
      wire = new AcpHandWire();
      agent = makeAgent(versions);
      await withinHandshake(agent.start());
    }
    protocolVersion = (agent as unknown as { negotiatedProtocolVersion?: number | null }).negotiatedProtocolVersion ?? (wire.live ? wire.version : undefined);
    sessionId = await withinHandshake(agent.newSession());
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw { code: -32600, message: 'ACP protocol: session/new missing sessionId' };
    }
    adapter.sessionOpened(sessionId, opts.cwd, protocolVersion !== undefined ? { protocolVersion } : {});
    if (opts.model) pickedModel = (await withinHandshake(agent.selectSessionModel(sessionId, opts.model)))?.modelId ?? null;
    const activeModel = agent.getSessionModels?.(sessionId)?.currentModelId ?? pickedModel;
    if (opts.spec.id === 'agy' && activeModel) {
      const pack = readLlmPackRaw().raw;
      const group = pack ? agyGroupOf(pack, activeModel) : null;
      if (group) pool = `${opts.spec.id}:${group}`;
    }
    adapter.turnStarted(`${sessionId}:1`);
    const sid = sessionId;
    turnClock = startHandTurnClock({
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      ownFolder: opts.ownFolder,
      watchFiles: opts.watchFiles,
      clock: opts.clock,
      now: opts.now,
      checkFileActivity: opts.checkFileActivity,
      onTimeout: (reason, summary) => {
        timedOut = true;
        timeoutSummary = summary;
        turnTimeout?.(reason, summary);
        agent.cancel(sid).catch(() => { /* noop */ });
      },
    });
    // With the raw-frame tap live, the wire check drives updates (both shapes); the SDK callback only serves a tap-less test agent.
    prompting = true;
    const result = await Promise.race([strict(agent.prompt(sid, [{ type: 'text', text: opts.prompt }], (u) => {
      if (!wire.live) { providerUpdate(u as unknown as Record<string, unknown>); adapter.update(u); }
    })), turnTimedOut]);
    if (timedOut) throw new Error(`ACP hand turn timeout (${timeoutSummary?.endReason ?? 'no_progress'}, ${timeoutSummary?.heldMs ?? 0}ms)`);
    // v2: the prompt result is an ack — the turn ends with state_update idle.
    const end = wire.live && wire.version >= 2
      ? await Promise.race([strict(idle), turnTimedOut])
      : { stopReason: result.stopReason as string, usage: result.usage };
    if (typeof end.stopReason !== 'string' || !end.stopReason.trim()) {
      throw { code: -32600, message: 'ACP protocol: session/prompt missing stopReason' };
    }
    const summary = turnClock.complete();
    const usage = pickHandUsage(end.usage);
    const ok = adapter.completed(end.stopReason, end.usage, opts.requireTools);
    debug.log(OBS, 'done', { hand: opts.spec.id, protocolVersion: protocolVersion ?? null, stopReason: end.stopReason, chars: adapter.agentText.length, allowed, denied, usage: usage ?? null, heldMs: summary.heldMs, endReason: summary.endReason });
    return {
      ok, text: adapter.agentText, sessionId, stopReason: end.stopReason, ...(usage ? { usage } : {}), ...(pickedModel !== undefined ? { pickedModel } : {}),
      ...(adapter.context ? { context: adapter.context } : {}), allowed, denied, durationMs: summary.heldMs,
      endReason: summary.endReason,
      ...(protocolVersion !== undefined ? { protocolVersion } : {}),
    };
  } catch (error) {
    const summary = timedOut ? timeoutSummary : turnClock?.summary();
    const failure = adapter.failed(timedOut ? new Error(`ACP hand turn timeout (${summary?.endReason ?? 'no_progress'}, ${summary?.heldMs ?? 0}ms)`) : error, opts.now, pool);
    debug.log(OBS, 'failed', { hand: opts.spec.id, class: failure.class, pool: failure.pool ?? null, resetAt: failure.resetAt ?? null, allowed, denied, ...(summary ? { heldMs: summary.heldMs, endReason: summary.endReason } : {}) }, { level: 'error' });
    return {
      ok: false, text: adapter.agentText, ...(sessionId ? { sessionId } : {}),
      ...(adapter.context ? { context: adapter.context } : {}), allowed, denied,
      durationMs: summary?.heldMs ?? Math.max(0, clockNow() - startedAt),
      ...(summary ? { endReason: summary.endReason } : {}),
      failure,
      ...(protocolVersion !== undefined ? { protocolVersion } : {}),
    };
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    turnClock?.cancel();
    try { await (turnClock ? turnClock.stopped(agent.stop()) : agent.stop()); } catch (e) {
      debug.log(OBS, 'stop-fail', { hand: opts.spec.id, message: (e as Error).message }, { level: 'error' });
    }
    await turnClock?.keepWorkOf(agent);
  }
}
