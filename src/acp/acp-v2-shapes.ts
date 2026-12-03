// ACP-SDK-2X — the v2 values the SDK does not reshape for elanous consumers.
//
// The shared ACP client (AcpAgent) talks to a v2 peer through the SDK 2.x v2 app
// API (`@agentclientprotocol/sdk/experimental/v2`): framing, initialize, method
// names (auth/login · session/prompt acks · $/cancel_request), MCP server typing
// and schema validation are the SDK's. What is left here is the part the SDK
// cannot know: every elanous consumer (LLM pool, hand runner, chat panes, skills)
// reads one v1-shaped contract, so a v2 *value* is shown to them in its v1 shape.
//
// Captured 12-03 against @agentclientprotocol/claude-agent-acp 0.114.0 (SDK 2.12 v2 schema):
//   initialize   — `info`/`capabilities` instead of `agentInfo`/`agentCapabilities`; session
//                  methods (list · resume · close) are baseline under `capabilities.session`.
//   updates      — `tool_call` is gone (the first `tool_call_update` creates the call), whole
//                  `agent_message`/`agent_thought` arrive after (or instead of) chunks,
//                  `tool_call_content_chunk` appends content, `state_update` reports
//                  running/idle/requires_action (the client reads it; consumers never see it).
//   permission   — `{ title, description, subject: { type: 'tool_call', toolCall } }`.
//   config       — session config options are keyed `configId` (v1: `id`).
//   MCP servers  — every entry carries a `type` (`stdio` included).

type Rec = Record<string, unknown>;

/** Signed-in state the peer reports (v2 `auth/status_update` · `AuthState`). */
export type AcpAuthState = 'authenticated' | 'unauthenticated' | 'not_required' | 'unknown';

/** Read a v2 `auth/status_update` state. */
export function acpAuthState(params: unknown): AcpAuthState {
  const state = isRec(params) ? params.state : undefined;
  return state === 'authenticated' || state === 'unauthenticated' || state === 'not_required' ? state : 'unknown';
}

/** Per-session memory the update shaper needs (one per session id). */
interface ShapeTrack {
  /** Message ids that streamed chunks (a later whole message is not repeated). */
  chunked: Set<string>;
  /** Tool calls already announced (v1 needs `tool_call` before `tool_call_update`), with their content so far. */
  tools: Map<string, unknown[]>;
}

/** v2 `session/update` values → the v1-shaped updates consumers read (zero or more per update).
 *  `state_update` is not shaped here: the client owns turn state. */
export class AcpV2UpdateShaper {
  private readonly sessions = new Map<string, ShapeTrack>();

  shape(sessionId: string, update: Rec): Rec[] {
    const track = this.track(sessionId);
    const kind = update.sessionUpdate;
    switch (kind) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        if (typeof update.messageId === 'string') track.chunked.add(update.messageId);
        return [update];
      case 'agent_message':
      case 'agent_thought': {
        if (typeof update.messageId === 'string' && track.chunked.has(update.messageId)) return [];
        const chunkKind = kind === 'agent_message' ? 'agent_message_chunk' : 'agent_thought_chunk';
        return (Array.isArray(update.content) ? update.content : []).filter(isRec)
          .map((content) => ({ sessionUpdate: chunkKind, content, ...(typeof update.messageId === 'string' ? { messageId: update.messageId } : {}) }));
      }
      case 'user_message':
      case 'user_message_chunk':
        // The live echo of our own prompt: v1 consumers never saw it.
        return [];
      case 'tool_call_update': {
        if (typeof update.toolCallId !== 'string') return [update];
        if (track.tools.has(update.toolCallId)) return [update];
        track.tools.set(update.toolCallId, Array.isArray(update.content) ? [...update.content] : []);
        const title = typeof update.title === 'string' ? update.title : typeof update.name === 'string' ? update.name : 'tool';
        return [{ ...update, sessionUpdate: 'tool_call', title, status: typeof update.status === 'string' ? update.status : 'pending' }];
      }
      case 'tool_call_content_chunk': {
        if (typeof update.toolCallId !== 'string') return [];
        const content = [...(track.tools.get(update.toolCallId) ?? []), update.content];
        track.tools.set(update.toolCallId, content);
        return [{ sessionUpdate: 'tool_call_update', toolCallId: update.toolCallId, content }];
      }
      case 'config_option_update':
        return [Array.isArray(update.configOptions) ? { ...update, configOptions: v1ConfigOptions(update.configOptions) } : update];
      case 'terminal_update':
      case 'terminal_output_chunk':
        return [];
      default:
        return [update];
    }
  }

  /** Forget a closed session. */
  forget(sessionId: string): void { this.sessions.delete(sessionId); }

  private track(sessionId: string): ShapeTrack {
    let t = this.sessions.get(sessionId);
    if (!t) { t = { chunked: new Set(), tools: new Map() }; this.sessions.set(sessionId, t); }
    return t;
  }
}

/** v1 client capabilities → v2 `capabilities` (only `auth` and `elicitation` exist in v2). */
export function v2ClientCapabilities(v1: unknown): Rec {
  const c = isRec(v1) ? v1 : {};
  const auth = isRec(c.auth) && c.auth.terminal ? { terminal: {} } : undefined;
  return {
    ...(auth ? { auth } : {}),
    ...(isRec(c.elicitation) ? { elicitation: c.elicitation } : {}),
    ...(isRec(c._meta) ? { _meta: c._meta } : {}),
  };
}

/** v2 initialize result → the v1 shape the capability parser and pool read (v2 fields kept). */
export function v1InitializeResult(result: Rec): Rec {
  const caps = isRec(result.capabilities) ? result.capabilities : {};
  const session = isRec(caps.session) ? caps.session : null;
  const prompt = session && isRec(session.prompt) ? session.prompt : {};
  const mcp = session && isRec(session.mcp) ? session.mcp : {};
  const has = (o: Rec, k: string): boolean => o[k] !== undefined && o[k] !== null && o[k] !== false;
  const meta = { ...(isRec(caps._meta) ? caps._meta : {}), ...(isRec(result._meta) ? result._meta : {}) };
  // v2 inserts a prompt sent to a busy session into the running turn — steering is part of the protocol.
  if (session && !isRec(meta.steering)) meta.steering = { supported: true, via: 'session/prompt' };
  const agentCapabilities: Rec = {
    loadSession: false,
    promptCapabilities: { image: has(prompt, 'image'), audio: has(prompt, 'audio'), embeddedContext: has(prompt, 'embeddedContext') },
    mcpCapabilities: { http: has(mcp, 'http'), sse: false },
    sessionCapabilities: session ? {
      list: {}, resume: {}, close: {},
      ...(has(session, 'fork') ? { fork: {} } : {}),
      ...(has(session, 'delete') ? { delete: {} } : {}),
      ...(has(session, 'additionalDirectories') ? { additionalDirectories: {} } : {}),
    } : {},
    ...(isRec(caps.auth) ? { auth: caps.auth } : {}),
    _meta: meta,
  };
  // v1 peers put vendor markers (steering) on the result's own `_meta`; v1 readers look there.
  return { ...result, ...(isRec(result.info) ? { agentInfo: result.info } : {}), agentCapabilities, _meta: meta };
}

/** v2 config options name themselves `configId`; v1 readers look for `id` (both are kept). */
export function v1ConfigOptions(options: unknown[]): unknown[] {
  return options.map((o) => (isRec(o) && typeof o.configId === 'string' && o.id === undefined ? { id: o.configId, ...o } : o));
}

/** v1 MCP server entries → v2 (every entry names its transport; a bare command is stdio). */
export function v2McpServers(servers: readonly unknown[]): Rec[] {
  return servers.filter(isRec).map((s) => (s.type === undefined && typeof s.command === 'string' ? { type: 'stdio', ...s } : s));
}

/** v2 permission request → v1 (`toolCall` + `options`). */
export function v1PermissionParams(params: Rec): Rec {
  const subject = isRec(params.subject) ? params.subject : {};
  const title = typeof params.title === 'string' ? params.title : 'ACP tool call';
  let toolCall: Rec;
  if (subject.type === 'tool_call' && isRec(subject.toolCall)) {
    toolCall = { ...subject.toolCall, title: typeof subject.toolCall.title === 'string' ? subject.toolCall.title : title };
  } else if (subject.type === 'command') {
    toolCall = {
      toolCallId: typeof subject.toolCallId === 'string' ? subject.toolCallId : `permission-${title}`,
      title, kind: 'execute', rawInput: { command: subject.command, ...(typeof subject.cwd === 'string' ? { cwd: subject.cwd } : {}) },
    };
  } else {
    toolCall = { toolCallId: `permission-${title}`, title, ...(Object.keys(subject).length ? { rawInput: subject } : {}) };
  }
  if (typeof params.description === 'string' && toolCall.rawInput === undefined) toolCall.rawInput = { description: params.description };
  return { sessionId: params.sessionId, toolCall, options: Array.isArray(params.options) ? params.options : [], ...(isRec(params._meta) ? { _meta: params._meta } : {}) };
}

export function isRec(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
