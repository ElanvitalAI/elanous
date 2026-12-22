// ACP-SDK-2X — the shared ACP client's connection to one peer, on the SDK 2.x app API.
//
// Negotiation is data: the backend spec lists the versions it may speak (highest
// first, `AcpBackendSpec.protocolVersions`). One `initialize` goes on the wire
// offering the highest; the answer picks the SDK entry point:
//   v2 → `@agentclientprotocol/sdk/experimental/v2/unstable` ClientApp (native v2: insertion
//        acks + `state_update` turn state, `$/cancel_request`, typed config options,
//        `auth/status_update`, typed MCP servers · the unstable set adds session/fork
//        and the turn `usage` on the idle state, both of which claude-agent-acp 0.114 sends)
//   v1 → `@agentclientprotocol/sdk/unstable` ClientApp (v1 with the unstable set SDK 1.5's default
//        entry carried — session/fork · usage — agy 1.5.22 answers 1 when offered 2)
// The SDK v2 client refuses a v1 answer (and would close the connection), so the
// probe is ours: the answer is kept and replayed to the chosen app as the reply to
// its own `initialize` — one handshake on the wire, no respawn. A peer that refuses
// the v2-shaped offer with a JSON-RPC request error is asked again offering 1 on
// the same stream.
//
// Both links expose one v1-shaped contract (AcpAgent's consumers never branch):
// `prompt()` resolves with { stopReason, usage } on both versions — on v2 the ack
// is followed by the session's idle `state_update`, which carries both.

import * as acp1 from '@agentclientprotocol/sdk/unstable';
import * as acp2 from '@agentclientprotocol/sdk/experimental/v2/unstable';
import type {
  AnyMessage,
  ClientCapabilities,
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
  SessionUpdate,
  StopReason,
  Stream,
} from '@agentclientprotocol/sdk';
import type { ForkSessionResponse } from '@agentclientprotocol/sdk/unstable';
import { debug, redactSecretText } from '../debug/log.js';
import {
  AcpV2UpdateShaper,
  acpAuthState,
  isRec,
  v1ConfigOptions,
  v1InitializeResult,
  v1PermissionParams,
  v2ClientCapabilities,
  v2McpServers,
  type AcpAuthState,
} from './acp-v2-shapes.js';
import { AcpProtocolVersionError, checkProtocolVersion } from './capabilities.js';
import { V1AsV2Link, type AcpTurnState, type V1ShimOpts } from './acp-v1-v2-shim.js';

export type { ForkSessionResponse };

type Rec = Record<string, unknown>;

/** JSON-RPC code v2 uses for a prompt cancelled before it was inserted. */
const REQUEST_CANCELLED = -32800;
/** Ids of the probe `initialize` attempts. Numeric like every id the SDK sends (some peers echo ids
 *  unquoted); the app's own `initialize` is answered locally, so its id never meets these on the wire. */
const PROBE_IDS = [0, 1] as const;

/** What the link calls back into (AcpAgent). Updates and permissions arrive in their v1 shape. */
export interface AcpLinkHost {
  sessionUpdate(sessionId: SessionId, update: SessionUpdate): void;
  requestPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse>;
  extNotification(method: string, params: Rec): void;
  authState?(state: AcpAuthState): void;
  /** Turn state (v2 `state_update`; synthesized for v1 peers by the shim). */
  turnState?(sessionId: SessionId, state: AcpTurnState): void;
}

export interface AcpPromptOutcome {
  stopReason: StopReason;
  usage?: unknown;
}

export interface AcpSessionRequest {
  sessionId: SessionId;
  cwd: string;
  mcpServers: McpServer[];
  _meta?: Record<string, unknown>;
}

/** One live connection, either version, one v1-shaped contract. */
export interface AcpLink {
  /** Protocol version the peer answered. */
  readonly version: number;
  /** The initialize answer in its v1 shape (`agentCapabilities`, `authMethods`, vendor `_meta`). */
  readonly initialize: Rec;
  /** Signed-in state the peer last reported (v2 `auth/status_update`; null = not reported). */
  readonly authState: AcpAuthState | null;
  newSession(req: { cwd: string; mcpServers: McpServer[]; _meta?: Record<string, unknown> }): Promise<NewSessionResponse>;
  loadSession(req: AcpSessionRequest): Promise<LoadSessionResponse>;
  resumeSession(req: AcpSessionRequest): Promise<ResumeSessionResponse>;
  forkSession(req: AcpSessionRequest): Promise<ForkSessionResponse>;
  listSessions(req: { cursor?: string; cwd?: string }): Promise<ListSessionsResponse>;
  setConfigOption(sessionId: SessionId, configId: string, value: string | boolean): Promise<{ configOptions?: SessionConfigOption[] | null }>;
  prompt(req: { sessionId: SessionId; prompt: ContentBlock[]; _meta?: Record<string, unknown> }): Promise<AcpPromptOutcome>;
  /** A vendor request (`_session/steering`, `_session/goal`, `elanous/session/steer`, `session/set_model` …). */
  request(method: string, params: Rec): Promise<Rec>;
  cancel(sessionId: SessionId): Promise<void>;
  closeSession(sessionId: SessionId): Promise<void>;
  close(): void;
}

export interface OpenAcpLinkOpts {
  /** Versions the backend may speak, highest first (absent = the SDK's stable v1 only). */
  versions?: readonly number[];
  clientInfo: { name: string; version: string };
  /** v1 client capabilities (v2 reads `auth`/`elicitation` from them). */
  clientCapabilities: ClientCapabilities & Rec;
  host: AcpLinkHost;
  /** Backend id for logs. */
  backendId: string;
  /** ACP-V1-PEER-V2-SHIM — what the v2 surface needs from a v1 peer (effort suffixes, the vendor's sign-in check). */
  shim?: V1ShimOpts;
}

/** Thrown when the peer ends the stream before answering `initialize`. */
export class AcpInitializeClosedError extends Error {
  constructor() { super('ACP peer closed the connection before answering initialize'); this.name = 'AcpInitializeClosedError'; }
}

/** Open a link: probe `initialize`, then hand the stream to the SDK app of the answered version. */
export async function openAcpLink(raw: Stream, opts: OpenAcpLinkOpts): Promise<AcpLink> {
  const versions = opts.versions && opts.versions.length > 0 ? opts.versions : undefined;
  const offered = versions ? Math.max(...versions) : acp1.PROTOCOL_VERSION;
  const probe = new InitializeProbe(raw);
  let response: Rec;
  try {
    response = await probe.ask(initializeParams(offered, opts));
  } catch (error) {
    // A peer that rejects the v2-shaped initialize as a malformed request speaks v1 only: ask again offering 1.
    if (offered < 2 || !versions?.includes(1) || !isJsonRpcRequestError(error)) throw error;
    debug.log('acp.client', 'protocol-fallback', { backendId: opts.backendId, from: offered, to: 1, message: redactSecretText(String((error as { message?: unknown }).message ?? error)) });
    response = await probe.ask(initializeParams(1, opts));
  }
  const peer = typeof response.protocolVersion === 'number' ? response.protocolVersion : NaN;
  // H2 #4 — fail loudly on a version outside the offer instead of silently proceeding.
  const versionErr = versions
    ? (versions.includes(peer) ? null : new AcpProtocolVersionError(offered, peer))
    : checkProtocolVersion(acp1.PROTOCOL_VERSION, peer);
  if (versionErr) throw versionErr;
  const stream = probe.release();
  // ACP-V1-PEER-V2-SHIM: a v1 peer is seen through the v2 surface; a v2 peer needs no shim (auto-off).
  if (peer >= 2) return V2Link.open(stream, response, opts);
  return V1AsV2Link.open(response, opts.host, opts.shim ?? {}, (host) => V1Link.open(stream, response, { ...opts, host }));
}

/** The offer: v2 spells `info`/`capabilities`; the v1 spellings ride along so a v1 peer reads its own and answers 1. */
function initializeParams(offered: number, opts: OpenAcpLinkOpts): Rec {
  return {
    protocolVersion: offered,
    clientInfo: opts.clientInfo,
    clientCapabilities: opts.clientCapabilities,
    ...(offered >= 2 ? { info: opts.clientInfo, capabilities: v2ClientCapabilities(opts.clientCapabilities) } : {}),
  };
}

/** Sends the probe `initialize` on the raw message stream and keeps the answer; `release()` returns a
 *  stream that answers the SDK app's own `initialize` with it and forwards everything else unchanged. */
class InitializeProbe {
  private readonly writer: WritableStreamDefaultWriter<AnyMessage>;
  private readonly reader: ReadableStreamDefaultReader<AnyMessage>;
  /** Frames the peer sent before the answer (replayed to the app in order). */
  private readonly early: AnyMessage[] = [];
  private answer: Rec | null = null;
  private attempt = 0;

  constructor(raw: Stream) {
    this.writer = raw.writable.getWriter();
    this.reader = raw.readable.getReader();
  }

  async ask(params: Rec): Promise<Rec> {
    const id = PROBE_IDS[Math.min(this.attempt++, PROBE_IDS.length - 1)];
    await this.writer.write({ jsonrpc: '2.0', id, method: 'initialize', params } as AnyMessage);
    for (;;) {
      const { value, done } = await this.reader.read();
      if (done) throw new AcpInitializeClosedError();
      const frame = value as Rec;
      if (frame.id === id && !('method' in frame)) {
        if (isRec(frame.error)) throw new acp1.RequestError(Number(frame.error.code), String(frame.error.message ?? 'initialize failed'), frame.error.data);
        this.answer = isRec(frame.result) ? frame.result : {};
        return this.answer;
      }
      this.early.push(value);
    }
  }

  release(): Stream {
    const { writer, reader, early } = this;
    let answer = this.answer;
    let toApp: ReadableStreamDefaultController<AnyMessage> | null = null;
    const readable = new ReadableStream<AnyMessage>({
      start(controller): void { toApp = controller; for (const frame of early) controller.enqueue(frame); },
      async pull(controller): Promise<void> {
        const { value, done } = await reader.read();
        if (done) { toApp = null; controller.close(); return; }
        controller.enqueue(value);
      },
      async cancel(reason): Promise<void> { toApp = null; await reader.cancel(reason); },
    });
    const writable = new WritableStream<AnyMessage>({
      async write(message): Promise<void> {
        const m = message as Rec;
        if (answer && m.method === 'initialize' && (typeof m.id === 'number' || typeof m.id === 'string')) {
          // The handshake already happened on the wire: the app gets the peer's answer.
          toApp?.enqueue({ jsonrpc: '2.0', id: m.id, result: answer } as AnyMessage);
          answer = null;
          return;
        }
        await writer.write(message);
      },
      async close(): Promise<void> { await writer.close(); },
      async abort(reason): Promise<void> { await writer.abort(reason); },
    });
    return { readable, writable };
  }
}

/** Stable ACP v1 over the SDK's default entry point. */
class V1Link implements AcpLink {
  readonly version: number;
  readonly authState = null;
  private constructor(private readonly conn: acp1.ClientConnection, readonly initialize: Rec) {
    this.version = Number(initialize.protocolVersion);
  }

  static async open(stream: Stream, response: Rec, opts: OpenAcpLinkOpts): Promise<AcpLink> {
    const { host } = opts;
    const app = acp1.client({ name: 'elanous' })
      .onNotification(acp1.methods.client.session.update, ({ params }) => { host.sessionUpdate(params.sessionId, params.update as SessionUpdate); })
      .onRequest(acp1.methods.client.session.requestPermission, async ({ params }) => await host.requestPermission(params as RequestPermissionRequest))
      // Filesystem + terminal capabilities are NOT advertised at initialize, so the agent shouldn't call these.
      .onRequest(acp1.methods.client.fs.readTextFile, () => { throw new Error('fs.readTextFile not supported by this client'); })
      .onRequest(acp1.methods.client.fs.writeTextFile, () => { throw new Error('fs.writeTextFile not supported by this client'); })
      .onNotification('*', ({ method, params }) => { host.extNotification(method, isRec(params) ? params : {}); });
    const conn = app.connect(stream);
    await conn.agent.request(acp1.methods.agent.initialize, {
      protocolVersion: Number(response.protocolVersion),
      clientInfo: opts.clientInfo,
      clientCapabilities: opts.clientCapabilities,
    });
    return new V1Link(conn, response);
  }

  newSession(req: { cwd: string; mcpServers: McpServer[]; _meta?: Record<string, unknown> }): Promise<NewSessionResponse> {
    return this.conn.agent.request(acp1.methods.agent.session.new, req);
  }
  loadSession(req: AcpSessionRequest): Promise<LoadSessionResponse> {
    return this.conn.agent.request(acp1.methods.agent.session.load, req);
  }
  resumeSession(req: AcpSessionRequest): Promise<ResumeSessionResponse> {
    return this.conn.agent.request(acp1.methods.agent.session.resume, req);
  }
  forkSession(req: AcpSessionRequest): Promise<ForkSessionResponse> {
    return this.conn.agent.request(acp1.methods.agent.session.fork, req);
  }
  listSessions(req: { cursor?: string; cwd?: string }): Promise<ListSessionsResponse> {
    return this.conn.agent.request(acp1.methods.agent.session.list, req);
  }
  setConfigOption(sessionId: SessionId, configId: string, value: string | boolean): Promise<{ configOptions?: SessionConfigOption[] | null }> {
    // v1 reads a select value bare and tags a boolean (`type: 'boolean'`).
    return this.conn.agent.request<{ configOptions?: SessionConfigOption[] | null }, Rec>('session/set_config_option', typeof value === 'boolean'
      ? { sessionId, configId, type: 'boolean', value }
      : { sessionId, configId, value });
  }
  async prompt(req: { sessionId: SessionId; prompt: ContentBlock[]; _meta?: Record<string, unknown> }): Promise<AcpPromptOutcome> {
    const response = await this.conn.agent.request(acp1.methods.agent.session.prompt, req);
    const usage = (response as typeof response & { usage?: unknown }).usage;
    return { stopReason: response.stopReason, ...(usage !== undefined && usage !== null ? { usage } : {}) };
  }
  async request(method: string, params: Rec): Promise<Rec> {
    return await this.conn.agent.request<Rec>(method, params);
  }
  cancel(sessionId: SessionId): Promise<void> {
    return this.conn.agent.notify(acp1.methods.agent.session.cancel, { sessionId });
  }
  async closeSession(sessionId: SessionId): Promise<void> {
    await this.conn.agent.request(acp1.methods.agent.session.close, { sessionId });
  }
  close(): void { this.conn.close(); }
}

interface V2Turn {
  /** `running`/`requires_action` seen after the prompt was sent (a stale idle snapshot cannot end it). */
  started: boolean;
  resolve(idle: Rec): void;
  reject(error: unknown): void;
}

/** ACP v2 over the SDK's `experimental/v2` entry point. */
class V2Link implements AcpLink {
  readonly version: number;
  readonly initialize: Rec;
  private auth: AcpAuthState | null = null;
  private readonly turns = new Map<string, V2Turn>();
  private readonly shaper = new AcpV2UpdateShaper();
  private conn!: acp2.ClientConnection;

  private constructor(response: Rec, private readonly opts: OpenAcpLinkOpts) {
    this.version = Number(response.protocolVersion);
    this.initialize = v1InitializeResult(response);
  }

  get authState(): AcpAuthState | null { return this.auth; }

  static async open(stream: Stream, response: Rec, opts: OpenAcpLinkOpts): Promise<AcpLink> {
    const link = new V2Link(response, opts);
    const { host } = opts;
    const app = acp2.client({ name: 'elanous' })
      .onNotification(acp2.methods.client.session.update, ({ params }) => { link.onUpdate(params.sessionId, params.update as unknown as Rec); })
      .onRequest(acp2.methods.client.session.requestPermission, async ({ params }) =>
        await host.requestPermission(v1PermissionParams(params as unknown as Rec) as unknown as RequestPermissionRequest) as unknown as acp2.RequestPermissionResponse)
      .onNotification('*', ({ method, params }) => {
        if (method === 'auth/status_update') {
          link.auth = acpAuthState(params);
          host.authState?.(link.auth);
          return;
        }
        host.extNotification(method, isRec(params) ? params : {});
      });
    link.conn = app.connect(stream);
    void link.conn.closed.then(() => link.failTurns(new Error('ACP connection closed')));
    await link.conn.agent.request(acp2.methods.agent.initialize, {
      protocolVersion: link.version,
      info: opts.clientInfo,
      capabilities: v2ClientCapabilities(opts.clientCapabilities),
    } as acp2.InitializeRequest);
    return link;
  }

  private onUpdate(sessionId: string, update: Rec): void {
    if (update.sessionUpdate === 'state_update') {
      if (update.state === 'running' || update.state === 'idle' || update.state === 'requires_action') {
        try {
          this.opts.host.turnState?.(sessionId, {
            state: update.state,
            ...(typeof update.stopReason === 'string' ? { stopReason: update.stopReason } : {}),
            ...(isRec(update.usage) ? { usage: update.usage } : {}),
          });
        } catch { /* an observer never breaks the turn */ }
      }
      const turn = this.turns.get(sessionId);
      if (!turn) return;
      if (update.state === 'running' || update.state === 'requires_action') { turn.started = true; return; }
      if (update.state === 'idle' && turn.started) { this.turns.delete(sessionId); turn.resolve(update); }
      return;
    }
    for (const shaped of this.shaper.shape(sessionId, update)) this.opts.host.sessionUpdate(sessionId, shaped as unknown as SessionUpdate);
  }

  private failTurns(error: Error): void {
    for (const [sid, turn] of this.turns) { this.turns.delete(sid); turn.reject(error); }
  }

  async newSession(req: { cwd: string; mcpServers: McpServer[]; _meta?: Record<string, unknown> }): Promise<NewSessionResponse> {
    const response = await this.conn.agent.request(acp2.methods.agent.session.new, {
      ...req, mcpServers: v2McpServers(req.mcpServers),
    } as unknown as acp2.NewSessionRequest);
    return withV1ConfigOptions(response as unknown as Rec) as unknown as NewSessionResponse;
  }
  loadSession(): Promise<LoadSessionResponse> {
    // v2 has no session/load (resume replaces it); the capability gate never lets a caller here.
    return Promise.reject(new acp1.RequestError(-32601, 'session/load is not part of ACP v2'));
  }
  async resumeSession(req: AcpSessionRequest): Promise<ResumeSessionResponse> {
    const response = await this.conn.agent.request(acp2.methods.agent.session.resume, {
      ...req, mcpServers: v2McpServers(req.mcpServers),
    } as unknown as acp2.ResumeSessionRequest);
    return withV1ConfigOptions(response as unknown as Rec) as unknown as ResumeSessionResponse;
  }
  async forkSession(req: AcpSessionRequest): Promise<ForkSessionResponse> {
    const response = await this.conn.agent.request(acp2.methods.agent.session.fork, {
      ...req, mcpServers: v2McpServers(req.mcpServers),
    } as unknown as acp2.ForkSessionRequest);
    return withV1ConfigOptions(response as unknown as Rec) as unknown as ForkSessionResponse;
  }
  async listSessions(req: { cursor?: string; cwd?: string }): Promise<ListSessionsResponse> {
    return await this.conn.agent.request(acp2.methods.agent.session.list, req as acp2.ListSessionsRequest) as unknown as ListSessionsResponse;
  }
  async setConfigOption(sessionId: SessionId, configId: string, value: string | boolean): Promise<{ configOptions?: SessionConfigOption[] | null }> {
    const response = await this.conn.agent.request(acp2.methods.agent.session.setConfigOption, (typeof value === 'boolean'
      ? { sessionId, configId, type: 'boolean', value }
      : { sessionId, configId, type: 'id', value }) as acp2.SetSessionConfigOptionRequest);
    return withV1ConfigOptions(response as unknown as Rec) as { configOptions?: SessionConfigOption[] | null };
  }

  async prompt(req: { sessionId: SessionId; prompt: ContentBlock[]; _meta?: Record<string, unknown> }): Promise<AcpPromptOutcome> {
    if (this.turns.has(req.sessionId)) throw new Error(`Session ${req.sessionId} already has a turn in flight`);
    let turn!: V2Turn;
    const idle = new Promise<Rec>((resolve, reject) => { turn = { started: false, resolve, reject }; });
    // The request can fail first and leave nobody waiting here; the close that follows must not become an unhandled error.
    idle.catch(() => {});
    // Registered before the request goes out: the running/idle snapshots that follow belong to this turn.
    this.turns.set(req.sessionId, turn);
    try {
      await this.conn.agent.request(acp2.methods.agent.session.prompt, req as unknown as acp2.PromptRequest);
    } catch (error) {
      if (this.turns.get(req.sessionId) === turn) this.turns.delete(req.sessionId);
      // v1 contract: a prompt cancelled before insertion resolves with stop reason `cancelled`.
      if ((error as { code?: unknown } | null)?.code === REQUEST_CANCELLED) return { stopReason: 'cancelled' };
      throw error;
    }
    const done = await idle;
    return {
      stopReason: (typeof done.stopReason === 'string' ? done.stopReason : 'end_turn') as StopReason,
      ...(isRec(done.usage) ? { usage: done.usage } : {}),
    };
  }

  async request(method: string, params: Rec): Promise<Rec> {
    if (method === '_session/steering') return await this.steer(params);
    return await this.conn.agent.request<Rec, Rec, string>(method, params);
  }

  /** v2 inserts a prompt sent to a busy session into the running turn (baseline steering). */
  private async steer(params: Rec): Promise<Rec> {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    // `promptRequired`: nothing runs, so nothing is started — the caller sends it as the next prompt.
    if (!this.turns.has(sessionId)) return { outcome: 'not-running' };
    const ack = await this.conn.agent.request(acp2.methods.agent.session.prompt, {
      sessionId, prompt: params.prompt, ...(isRec(params._meta) ? { _meta: params._meta } : {}),
    } as unknown as acp2.PromptRequest);
    return { outcome: 'injected', ...(typeof ack.messageId === 'string' ? { messageId: ack.messageId } : {}) };
  }

  cancel(sessionId: SessionId): Promise<void> {
    return this.conn.agent.notify(acp2.methods.agent.session.cancel, { sessionId });
  }
  async closeSession(sessionId: SessionId): Promise<void> {
    await this.conn.agent.request(acp2.methods.agent.session.close, { sessionId });
    this.shaper.forget(sessionId);
  }
  close(): void { this.conn.close(); }
}

function withV1ConfigOptions(result: Rec): Rec {
  return Array.isArray(result.configOptions) ? { ...result, configOptions: v1ConfigOptions(result.configOptions) } : result;
}

/** ACP v2 «protocol version mismatch» (v2 Preview 2.0.0-beta.1) — a peer that cannot speak the offered version says so with it. */
export const ACP_VERSION_MISMATCH = -32022;

/** A JSON-RPC «invalid request / parse / params» error (-32600…-32700) or the v2 version-mismatch error (-32022) — how a v1-only
 *  peer refuses a v2 initialize (HQ-ACP-RELAY · ACP-BACKENDS-STATUS 12-06 ⑤: -32022 is asked again offering 1). */
export function isJsonRpcRequestError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'number' && ((code <= -32600 && code >= -32700) || code === ACP_VERSION_MISMATCH);
}
