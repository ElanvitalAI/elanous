// One ACP hand turn: spawn → initialize → session/new(cwd) → session/prompt →
// hand contract events (acp-hand-event-adapter) → stop. Reuses the shared
// AcpAgent client; a hand differs only by its backend spec. First hand = agy
// (Google Antigravity CLI · `agy acp` · personal subscription login ·
// 12-01 decision «agy 는 자동 손» — HAND-CONTRACT §2a; auto-approval with the
// destructive list refused · never a commander seat).
import { AcpAgent, type AcpAgentOpts } from './client.js';
import type { AcpBackendSpec } from './backend-registry.js';
import { AcpHandEventAdapter, decideHandPermission, type HandEventSink, type HandFailure } from './acp-hand-event-adapter.js';
import { debug } from '../debug/log.js';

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
  extraBinCandidates: ['/opt/homebrew/bin/agy', '/usr/local/bin/agy'],
};

export interface AcpHandTurnOpts {
  spec: AcpBackendSpec;
  /** Cell worktree — ACP session cwd. */
  cwd: string;
  prompt: string;
  emit: HandEventSink;
  env?: Record<string, string>;
  model?: string;
  timeoutMs?: number;
  handshakeTimeoutMs?: number;
  createAgent?: (opts: AcpAgentOpts) => Pick<AcpAgent, 'start' | 'newSession' | 'selectSessionModel' | 'prompt' | 'cancel' | 'stop'>;
  now?: () => Date;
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
  failure?: HandFailure;
}

const OBS = 'acp.hand';

export async function runAcpHandTurn(opts: AcpHandTurnOpts): Promise<AcpHandTurnResult> {
  const startedAt = Date.now();
  const adapter = new AcpHandEventAdapter(opts.emit, { hand: opts.spec.id });
  let allowed = 0;
  let denied = 0;
  const agentOpts: AcpAgentOpts = {
    backendId: opts.spec.id,
    backendSpec: opts.spec,
    env: { ...(process.env as Record<string, string>), ...opts.env },
    cwd: opts.cwd,
    log: (message) => debug.log(OBS, 'agent-log', { hand: opts.spec.id, message }),
    permissionApprover: async (req) => {
      const id = adapter.requestOpened(req);
      const verdict = decideHandPermission(req);
      if (verdict.decision === 'allow') allowed++; else denied++;
      adapter.requestResolved(id, verdict);
      debug.log(OBS, 'permission', { hand: opts.spec.id, kind: req.kind ?? null, decision: verdict.decision, reason: verdict.reason });
      return verdict.decision === 'allow';
    },
  };
  const agent = opts.createAgent ? opts.createAgent(agentOpts) : new AcpAgent(agentOpts);
  const handshakeMs = opts.handshakeTimeoutMs ?? 60_000;
  const timeoutMs = opts.timeoutMs ?? 1_800_000;
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  const withinHandshake = <T>(step: Promise<T>): Promise<T> => Promise.race([step, new Promise<never>((_, reject) => {
    handshakeTimer = setTimeout(() => reject(new Error(`ACP handshake timeout (${handshakeMs}ms)`)), handshakeMs);
  })]).finally(() => { if (handshakeTimer) clearTimeout(handshakeTimer); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let sessionId: string | undefined;
  try {
    await withinHandshake(agent.start());
    sessionId = await withinHandshake(agent.newSession());
    adapter.sessionOpened(sessionId, opts.cwd);
    if (opts.model) await withinHandshake(agent.selectSessionModel(sessionId, opts.model));
    adapter.turnStarted(`${sessionId}:1`);
    const sid = sessionId;
    timer = setTimeout(() => { timedOut = true; agent.cancel(sid).catch(() => { /* noop */ }); }, timeoutMs);
    const result = await agent.prompt(sid, [{ type: 'text', text: opts.prompt }], (u) => adapter.update(u));
    if (timedOut) throw new Error(`ACP hand turn timeout (${timeoutMs}ms)`);
    adapter.completed(result.stopReason, result.usage);
    const ok = result.stopReason !== 'cancelled' && result.stopReason !== 'refusal';
    debug.log(OBS, 'done', { hand: opts.spec.id, stopReason: result.stopReason, chars: adapter.agentText.length, allowed, denied, usage: result.usage ?? null });
    return {
      ok, text: adapter.agentText, sessionId, stopReason: result.stopReason, usage: result.usage,
      ...(adapter.context ? { context: adapter.context } : {}), allowed, denied, durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    const failure = adapter.failed(timedOut ? new Error(`ACP hand turn timeout (${timeoutMs}ms)`) : error, opts.now);
    debug.log(OBS, 'failed', { hand: opts.spec.id, class: failure.class, resetAt: failure.resetAt ?? null, allowed, denied }, { level: 'error' });
    return {
      ok: false, text: adapter.agentText, ...(sessionId ? { sessionId } : {}),
      ...(adapter.context ? { context: adapter.context } : {}), allowed, denied, durationMs: Date.now() - startedAt, failure,
    };
  } finally {
    if (timer) clearTimeout(timer);
    try { await agent.stop(); } catch (e) {
      debug.log(OBS, 'stop-fail', { hand: opts.spec.id, message: (e as Error).message }, { level: 'error' });
    }
  }
}
