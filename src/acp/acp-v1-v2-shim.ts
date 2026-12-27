// ACP-V1-PEER-V2-SHIM — one v2-shaped path above our ACP client, whatever the peer speaks.
//
// A v2 peer gives turn state, auth status, typed config options and steering natively
// (acp-client-link.ts V2Link). A v1-only peer (agy 1.5.22 answers protocolVersion 1) does
// not, so this shim synthesizes the same surface from the v1 lifecycle — callers above
// `AcpLink` cannot tell which one they talk to. When the peer negotiates v2 the shim is
// not built (auto-off).
//
//   turn state   running at prompt start · requires_action while a permission is open ·
//                idle at the end with the stop reason and the summed usage of every inner prompt
//   auth status  the vendor CLI's own status command (spec.authStatus · agy: `agy usage`),
//                checked at open, after a failed prompt and — when the spec sets `recheckMs` — at a
//                prompt start once that long has passed (no timer runs); reported
//                on change, as v2's `auth/status_update` is
//   config       a peer that sends typed config options keeps them (agy 1.5.22 sends model ·
//                thought_level · mode — captured 12-03); otherwise `model` + `effort` select options
//                are built from the session's advertised model ids and the spec's effort suffixes
//                (agy ids: <model>-low/-medium/-high/-xhigh) and a change is the v1
//                `session/set_model` with the concrete id
//   cancel       v1 `session/cancel`
//   steering     a policy, behind the v2 steer API (`_session/steering` → { outcome: 'injected' }):
//                non-urgent → queued and sent as the next prompt of the same session when the
//                running one ends (no cancel, no extra cost); urgent (`_meta.steering.urgency`
//                = 'urgent') → the running prompt is cancelled and the new message is sent in
//                the same session (history kept — only the new message is extra). The caller's
//                prompt() resolves once, after the last inner prompt.
//   fork         not emulated (CEO 12-03): a v1 peer without a native `session/fork` reports it unsupported.
//   native ext   a v1 peer that advertises its own steering (`_meta.steering.supported`) or fork keeps
//                serving them — the shim only fills what is missing.
//
// Compliance (Google Antigravity terms 6(b)): everything here runs inside OUR ACP client.
// agy stays the unmodified vendor binary spoken to over its own `agy acp` stdio with the
// user's own login, one session per worker; nothing intercepts or re-serves its model
// endpoint, patches its files, or pools / switches accounts. The status check runs the
// vendor's own CLI command.

import type {
  ContentBlock,
  ListSessionsResponse,
  LoadSessionResponse,
  McpServer,
  NewSessionResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionResponse,
  SessionConfigOption,
  SessionId,
  StopReason,
} from '@agentclientprotocol/sdk';
import { RequestError } from '@agentclientprotocol/sdk';
import { debug } from '../debug/log.js';
import type { AcpLink, AcpLinkHost, AcpPromptOutcome, AcpSessionRequest, ForkSessionResponse } from './acp-client-link.js';
import { isRec, type AcpAuthState } from './acp-v2-shapes.js';

type Rec = Record<string, unknown>;

/** Turn state the link reports (v2 `state_update` · synthesized for v1 peers). */
export interface AcpTurnState {
  state: 'running' | 'idle' | 'requires_action';
  stopReason?: string;
  usage?: unknown;
}

export interface V1ShimOpts {
  /** Effort levels the peer encodes as model-id suffixes, lowest first (agy: low · medium · high · xhigh). */
  effortSuffixes?: readonly string[];
  /** The vendor's own sign-in check (absent = auth status not reported). */
  /** `fresh` = a prompt just failed: an answer from before it does not count. */
  authProbe?: (fresh?: boolean) => Promise<AcpAuthState>;
  /** Re-run the check at a prompt start once this long (ms) has passed since the last one (absent = open + failures only). */
  authRecheckMs?: number;
}

interface ShimTurn {
  /** Non-urgent steering, sent as the next prompt when the running one ends. */
  queue: ContentBlock[][];
  /** Urgent steering, sent right after the running prompt is cancelled. */
  urgent: ContentBlock[] | null;
  /** The caller cancelled: nothing queued is sent. */
  cancelled: boolean;
  usage: Rec | undefined;
}

interface ModelSelection {
  /** Concrete ids the session advertised. */
  ids: string[];
  names: Map<string, string>;
  current: string;
}

let steerSeq = 0;

/** A v1 link seen through the v2 surface. */
export class V1AsV2Link implements AcpLink {
  readonly version: number;
  readonly initialize: Rec;
  private auth: AcpAuthState | null = null;
  private readonly turns = new Map<string, ShimTurn>();
  private readonly pendingSteering = new Map<string, ContentBlock[]>();
  private readonly models = new Map<string, ModelSelection>();
  /** Sessions whose peer sent typed config options itself (agy 1.5.22 does): served natively. */
  private readonly nativeConfig = new Set<string>();
  private readonly effort: readonly string[];
  /** When the vendor check last ran (ms since epoch). */
  private authCheckedAt = 0;
  private authGeneration = 0;
  /** The peer serves `_session/steering` itself (its initialize advertised it). */
  private readonly nativeSteering: boolean;
  /** The peer serves `session/fork` itself. */
  private readonly nativeFork: boolean;
  private inner!: AcpLink;

  private constructor(initialize: Rec, private readonly host: AcpLinkHost, private readonly opts: V1ShimOpts) {
    this.version = Number(initialize.protocolVersion);
    this.effort = opts.effortSuffixes ?? [];
    const meta = isRec(initialize._meta) ? initialize._meta : {};
    this.nativeSteering = isRec(meta.steering) && meta.steering.supported === true;
    const caps = isRec(initialize.agentCapabilities) ? initialize.agentCapabilities : {};
    this.nativeFork = isRec(caps.sessionCapabilities) && caps.sessionCapabilities.fork != null;
    this.initialize = shimInitialize(initialize);
  }

  /** Build the shim around a v1 link: `openInner` receives the host the v1 link must call back into. */
  static async open(initialize: Rec, host: AcpLinkHost, opts: V1ShimOpts, openInner: (host: AcpLinkHost) => Promise<AcpLink>): Promise<V1AsV2Link> {
    const shim = new V1AsV2Link(initialize, host, opts);
    shim.inner = await openInner(shim.innerHost());
    if (opts.authProbe) void shim.checkAuth('open');
    return shim;
  }

  get authState(): AcpAuthState | null { return this.auth; }

  /** Turn state of a session right now (idle when nothing runs). */
  turnState(sessionId: string): AcpTurnState['state'] { return this.turns.has(sessionId) ? 'running' : 'idle'; }

  private innerHost(): AcpLinkHost {
    return {
      sessionUpdate: (sessionId, update) => this.host.sessionUpdate(sessionId, update),
      extNotification: (method, params) => this.host.extNotification(method, params),
      requestPermission: async (params: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
        const running = this.turns.has(params.sessionId);
        if (running) this.emitState(params.sessionId, { state: 'requires_action' });
        try { return await this.host.requestPermission(params); }
        finally { if (running && this.turns.has(params.sessionId)) this.emitState(params.sessionId, { state: 'running' }); }
      },
    };
  }

  private emitState(sessionId: string, state: AcpTurnState): void {
    try { this.host.turnState?.(sessionId, state); } catch { /* an observer never breaks the turn */ }
  }

  private async checkAuth(reason: 'open' | 'periodic' | 'prompt-failed'): Promise<void> {
    this.authCheckedAt = Date.now();
    const generation = ++this.authGeneration;
    let state: AcpAuthState;
    try { state = await this.opts.authProbe!(reason === 'prompt-failed'); } catch { state = 'unknown'; }
    if (generation !== this.authGeneration) return;
    debug.log('acp.client', 'v1-shim-auth', { reason, state });
    if (state === this.auth) return;
    this.auth = state;
    this.host.authState?.(state);
  }

  // ── sessions · config options ─────────────────────────────────────────────────────────────────

  async newSession(req: { cwd: string; mcpServers: McpServer[]; _meta?: Record<string, unknown> }): Promise<NewSessionResponse> {
    const response = await this.inner.newSession(req);
    return this.withConfigOptions(response.sessionId, response as unknown as Rec) as unknown as NewSessionResponse;
  }
  async loadSession(req: AcpSessionRequest): Promise<LoadSessionResponse> {
    return this.withConfigOptions(req.sessionId, await this.inner.loadSession(req) as unknown as Rec) as unknown as LoadSessionResponse;
  }
  async resumeSession(req: AcpSessionRequest): Promise<ResumeSessionResponse> {
    return this.withConfigOptions(req.sessionId, await this.inner.resumeSession(req) as unknown as Rec) as unknown as ResumeSessionResponse;
  }
  forkSession(req: AcpSessionRequest): Promise<ForkSessionResponse> {
    if (this.nativeFork) return this.inner.forkSession(req);
    // Not emulated (a fork would replay the whole history at the vendor's cost): reported unsupported.
    return Promise.reject(new RequestError(-32601, 'session/fork is not supported by this peer'));
  }
  listSessions(req: { cursor?: string; cwd?: string }): Promise<ListSessionsResponse> { return this.inner.listSessions(req); }

  /** v1 legacy `models` → v2-typed `model` + `effort` select options (kept when the peer already sends configOptions). */
  private withConfigOptions(sessionId: string, response: Rec): Rec {
    const models = isRec(response.models) ? response.models : null;
    if (models && Array.isArray(models.availableModels)) {
      const names = new Map<string, string>();
      for (const m of models.availableModels) if (isRec(m) && typeof m.modelId === 'string') names.set(m.modelId, typeof m.name === 'string' ? m.name : m.modelId);
      const current = typeof models.currentModelId === 'string' ? models.currentModelId : [...names.keys()][0] ?? '';
      this.models.set(sessionId, { ids: [...names.keys()], names, current });
    }
    if (Array.isArray(response.configOptions)) { this.nativeConfig.add(sessionId); return response; }
    const options = this.configOptions(sessionId);
    return options.length ? { ...response, configOptions: options } : response;
  }

  /** The session's `model` (base id) and `effort` (suffix) options. */
  configOptions(sessionId: string): SessionConfigOption[] {
    const sel = this.models.get(sessionId);
    if (!sel || sel.ids.length === 0) return [];
    const { base, effort } = splitEffort(sel.current, this.effort);
    const bases = [...new Set(sel.ids.map((id) => splitEffort(id, this.effort).base))];
    const out: Rec[] = [{
      id: 'model', configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: base,
      options: bases.map((b) => ({ value: b, name: baseName(b, sel, this.effort) })),
    }];
    const levels = this.effort.filter((e) => sel.ids.includes(`${base}-${e}`));
    if (levels.length) {
      out.push({
        id: 'effort', configId: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: effort ?? levels[0],
        options: levels.map((e) => ({ value: e, name: e })),
      });
    }
    return out as unknown as SessionConfigOption[];
  }

  async setConfigOption(sessionId: SessionId, configId: string, value: string | boolean): Promise<{ configOptions?: SessionConfigOption[] | null }> {
    const sel = this.nativeConfig.has(sessionId) ? undefined : this.models.get(sessionId);
    if (!sel || (configId !== 'model' && configId !== 'effort') || typeof value !== 'string') {
      return this.inner.setConfigOption(sessionId, configId, value);
    }
    const { base, effort } = splitEffort(sel.current, this.effort);
    // `effort` is built from model-id suffixes only when the peer encodes it that way (agy). A peer without
    // suffix levels for this model (claude-agent-acp: `effort` is its own session option) gets the call as is —
    // translating it would refuse a level the peer takes (12-03 sweep: claude ran at effort=none).
    if (configId === 'effort' && !this.effort.some((e) => sel.ids.includes(`${base}-${e}`))) {
      return this.inner.setConfigOption(sessionId, configId, value);
    }
    const modelId = configId === 'model'
      ? pickModel(sel.ids, value, effort, this.effort)
      : sel.ids.includes(`${base}-${value}`) ? `${base}-${value}` : null;
    if (!modelId) throw RequestError.invalidParams({ configId, value }, `unknown ${configId}: ${value}`);
    await this.inner.request('session/set_model', { sessionId, modelId });
    sel.current = modelId;
    return { configOptions: this.configOptions(sessionId) };
  }

  // ── turns · steering · cancel ─────────────────────────────────────────────────────────────────

  async prompt(req: { sessionId: SessionId; prompt: ContentBlock[]; _meta?: Record<string, unknown> }): Promise<AcpPromptOutcome> {
    const sid = req.sessionId;
    if (this.turns.has(sid)) throw new Error(`Session ${sid} already has a turn in flight`);
    const turn: ShimTurn = { queue: [], urgent: null, cancelled: false, usage: undefined };
    this.turns.set(sid, turn);
    this.emitState(sid, { state: 'running' });
    const recheck = this.opts.authRecheckMs;
    if (this.opts.authProbe && recheck !== undefined && Date.now() - this.authCheckedAt >= recheck) void this.checkAuth('periodic');
    let steered = this.pendingSteering.get(sid) ?? [];
    this.pendingSteering.delete(sid);
    let blocks = [...steered, ...req.prompt];
    let meta = req._meta;
    let stopReason: StopReason = 'end_turn';
    try {
      for (;;) {
        let out: AcpPromptOutcome;
        try {
          out = await this.inner.prompt({ sessionId: sid, prompt: blocks, ...(meta ? { _meta: meta } : {}) });
        } catch (error) {
          if (this.opts.authProbe) void this.checkAuth('prompt-failed');
          throw error;
        }
        steered = [];
        turn.usage = addUsage(turn.usage, out.usage);
        stopReason = out.stopReason;
        if (turn.cancelled) { stopReason = 'cancelled'; break; }
        // Urgent steering: we cancelled the inner prompt — the new message goes next, same session.
        if (turn.urgent) { blocks = steered = turn.urgent; turn.urgent = null; meta = undefined; continue; }
        if (out.stopReason === 'cancelled') break;
        // Non-urgent steering: the turn boundary is here — send what queued as the next prompt.
        if (turn.queue.length) { blocks = steered = turn.queue.flat(); turn.queue = []; meta = undefined; continue; }
        break;
      }
    } catch (error) {
      // Ordinary queued input has not reached the peer: carry it into the next caller turn.
      // Urgent input and attempted steering need an explicit failed-delivery row instead.
      const queued = turn.queue.flat();
      if (!turn.cancelled && !turn.urgent && queued.length) {
        this.pendingSteering.set(sid, queued);
        debug.log('acp.client', 'v1-shim-steer-retained', { sessionId: sid, blocks: queued.length });
      }
      const failed = turn.cancelled ? [] : [...steered, ...(turn.urgent ?? []), ...(turn.urgent ? queued : [])];
      this.turns.delete(sid);
      this.emitState(sid, { state: 'idle', stopReason: 'error' });
      throw failed.length ? steeringFailure(error, failed) : error;
    }
    this.turns.delete(sid);
    this.emitState(sid, { state: 'idle', stopReason, ...(turn.usage ? { usage: turn.usage } : {}) });
    return { stopReason, ...(turn.usage ? { usage: turn.usage } : {}) };
  }

  async request(method: string, params: Rec): Promise<Rec> {
    if (method === '_session/steering' && !this.nativeSteering) return this.steer(params);
    const out = await this.inner.request(method, params);
    if (method === 'session/set_model' && typeof params.sessionId === 'string' && typeof params.modelId === 'string') {
      const sel = this.models.get(params.sessionId);
      if (sel) sel.current = params.modelId;
    }
    return out;
  }

  /** The v2 steer API on a v1 peer: same answers (`injected` / `not-running`), policy by urgency. */
  private async steer(params: Rec): Promise<Rec> {
    const sid = typeof params.sessionId === 'string' ? params.sessionId : '';
    const turn = this.turns.get(sid);
    if (!turn || turn.cancelled) return { outcome: 'not-running' };
    const blocks = (Array.isArray(params.prompt) ? params.prompt : []) as ContentBlock[];
    const steering = isRec(params._meta) && isRec(params._meta.steering) ? params._meta.steering : {};
    const urgent = steering.urgency === 'urgent';
    if (urgent) {
      const first = turn.urgent === null;
      // What was queued goes first, then the urgent message — nothing steered is dropped.
      turn.urgent = [...(turn.urgent ?? []), ...turn.queue.flat(), ...blocks];
      turn.queue = [];
      if (first) {
        try { await this.inner.cancel(sid as SessionId); }
        catch (error) {
          const failed = turn.urgent ?? blocks;
          turn.urgent = null;
          throw steeringFailure(error, failed);
        }
      }
    } else {
      turn.queue.push(blocks);
    }
    debug.log('acp.client', 'v1-shim-steer', { sessionId: sid, urgent });
    return { outcome: 'injected', messageId: `elanous-steer-${++steerSeq}` };
  }

  async cancel(sessionId: SessionId): Promise<void> {
    this.pendingSteering.delete(sessionId);
    const turn = this.turns.get(sessionId);
    if (turn) { turn.cancelled = true; turn.queue = []; turn.urgent = null; }
    await this.inner.cancel(sessionId);
  }

  async closeSession(sessionId: SessionId): Promise<void> {
    this.pendingSteering.delete(sessionId);
    this.models.delete(sessionId);
    this.nativeConfig.delete(sessionId);
    await this.inner.closeSession(sessionId);
  }

  close(): void {
    this.pendingSteering.clear();
    this.inner.close();
  }
}

/** v1 initialize → what the shim offers: steering supported (the peer's own marker kept when it has one); fork only when native. */
function shimInitialize(initialize: Rec): Rec {
  const meta = { ...(isRec(initialize._meta) ? initialize._meta : {}) };
  if (!isRec(meta.steering) || meta.steering.supported !== true) meta.steering = { supported: true, via: 'elanous-v1-shim' };
  return { ...initialize, _meta: meta };
}

function splitEffort(id: string, levels: readonly string[]): { base: string; effort: string | null } {
  for (const e of levels) if (id.endsWith(`-${e}`)) return { base: id.slice(0, -(e.length + 1)), effort: e };
  return { base: id, effort: null };
}

function baseName(base: string, sel: ModelSelection, levels: readonly string[]): string {
  const id = sel.ids.find((m) => splitEffort(m, levels).base === base) ?? base;
  return (sel.names.get(id) ?? base).replace(/\s*\((low|medium|high|xhigh|max)\)\s*$/i, '');
}

/** A base id (or a concrete one) → the concrete id, keeping the current effort when the base offers it. */
function pickModel(ids: readonly string[], value: string, effort: string | null, levels: readonly string[]): string | null {
  if (ids.includes(value) && splitEffort(value, levels).effort !== null) return value;
  if (effort && ids.includes(`${value}-${effort}`)) return `${value}-${effort}`;
  if (ids.includes(value)) return value;
  for (const e of levels) if (ids.includes(`${value}-${e}`)) return `${value}-${e}`;
  return null;
}

/** Sum the numeric usage fields of the inner prompts of one turn. */
function addUsage(sum: Rec | undefined, next: unknown): Rec | undefined {
  if (!isRec(next)) return sum;
  const out: Rec = { ...(sum ?? {}) };
  for (const [k, v] of Object.entries(next)) {
    if (typeof v === 'number') out[k] = (typeof out[k] === 'number' ? out[k] as number : 0) + v;
    else if (!(k in out)) out[k] = v;
  }
  return out;
}

/** Returned on the prompt/steer rejection so acknowledged input has a recoverable reason row. */
function steeringFailure(error: unknown, prompt: ContentBlock[]): RequestError {
  const reason = error instanceof Error ? error.message : String(error);
  debug.log('acp.client', 'v1-shim-steer-failed', { reason, blocks: prompt.length });
  return new RequestError(error instanceof RequestError ? error.code : -32603, reason, {
    cause: error instanceof RequestError ? error.data : undefined,
    failedSteering: [{ outcome: 'failed', reason, prompt }],
  });
}
