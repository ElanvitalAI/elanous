// ACP hand wire check (HAND-ADAPTER-ACP · 내부 문서 `HAND-CONTRACT` §2 ③
// «spec strict — unknown fields ignored · a missing required field = `protocol`
// failure · v2 negotiation falls back to v1»). Pure: the hand runner feeds it the
// raw frames the shared ACP client already sees (AcpAgentOpts.onFrame), so no
// second JSON-RPC client exists. It reads both shapes the pinned SDK knows:
//   v1 — `@agentclientprotocol/sdk` (PROTOCOL_VERSION 1): the turn ends with the
//        session/prompt result `{ stopReason, usage? }`.
//   v2 — the SDK's draft `experimental/v2` schema (PROTOCOL_VERSION 2): the prompt
//        result is only an ack `{ messageId }`, chunks carry `messageId`, and the
//        turn ends with `session/update` `state_update { state: 'idle', stopReason?, usage? }`.
// Only the fields the hand contract reads are required; everything else is ignored.

/** What one incoming frame means for the hand turn. */
export interface AcpWireVerdict {
  /** A required field is missing or malformed → the turn fails with class `protocol`. */
  violation?: string;
  /** A well-formed session/update payload (the `update` object) for the event adapter. */
  update?: Record<string, unknown>;
  /** v2 turn end (`state_update` idle). */
  idle?: { stopReason: string; usage?: unknown };
}

/** The JSON-RPC envelope version (not a policy value). */
const JSONRPC_VERSION = '2.0';

/** Required fields per known session/update kind. Unknown kinds pass untouched (ignored). */
const UPDATE_REQUIRED: Readonly<Record<string, (u: Record<string, unknown>, version: number) => string | undefined>> = {
  user_message_chunk: chunk,
  agent_message_chunk: chunk,
  agent_thought_chunk: chunk,
  user_message: messageIdOnly,
  agent_message: messageIdOnly,
  agent_thought: messageIdOnly,
  tool_call: (u) => str(u, 'toolCallId') ?? str(u, 'title'),
  tool_call_update: (u) => str(u, 'toolCallId'),
  plan: (u) => (Array.isArray(u.entries) ? undefined : 'entries'),
  usage_update: (u) => num(u, 'used') ?? num(u, 'size'),
  available_commands_update: (u) => (Array.isArray(u.availableCommands) ? undefined : 'availableCommands'),
  state_update: (u) => str(u, 'state'),
};

function chunk(u: Record<string, unknown>, version: number): string | undefined {
  if (!isRecord(u.content) || typeof u.content.type !== 'string') return 'content';
  return version >= 2 ? str(u, 'messageId') : undefined;
}

function messageIdOnly(u: Record<string, unknown>): string | undefined {
  return str(u, 'messageId');
}

function str(o: Record<string, unknown>, key: string): string | undefined {
  return typeof o[key] === 'string' ? undefined : key;
}

function num(o: Record<string, unknown>, key: string): string | undefined {
  return typeof o[key] === 'number' && Number.isFinite(o[key]) ? undefined : key;
}

/** One instance per ACP connection (a fallback reconnect gets a fresh one). */
export class AcpHandWire {
  private readonly pending = new Map<string, string>();
  private protocol = 1;
  private negotiatedSeen = false;

  /** Protocol version the peer answered at initialize (1 until then). */
  get version(): number { return this.protocol; }
  /** True once the initialize result passed through the tap — the tap, not the SDK callback, drives updates. */
  get live(): boolean { return this.negotiatedSeen; }

  outgoing(frame: unknown): void {
    if (!isRecord(frame) || typeof frame.method !== 'string') return;
    if (typeof frame.id === 'number' || typeof frame.id === 'string') this.pending.set(String(frame.id), frame.method);
  }

  incoming(frame: unknown): AcpWireVerdict {
    if (!isRecord(frame)) return { violation: 'frame is not a JSON object' };
    if (frame.jsonrpc !== JSONRPC_VERSION) return { violation: 'frame without jsonrpc' };
    if (typeof frame.method === 'string') return this.call(frame.method, frame);
    return this.response(frame);
  }

  private call(method: string, frame: Record<string, unknown>): AcpWireVerdict {
    const params = frame.params;
    if (method === 'session/update') {
      if (!isRecord(params)) return { violation: 'session/update without params' };
      if (typeof params.sessionId !== 'string') return { violation: 'session/update without sessionId' };
      const update = params.update;
      if (!isRecord(update)) return { violation: 'session/update without update' };
      const kind = update.sessionUpdate;
      if (typeof kind !== 'string') return { violation: 'session/update without sessionUpdate' };
      const check = UPDATE_REQUIRED[kind];
      const missing = check ? check(update, this.protocol) : undefined;
      if (missing) return { violation: `session/update ${kind} without ${missing}` };
      if (kind === 'state_update' && update.state === 'idle') {
        const stopReason = typeof update.stopReason === 'string' ? update.stopReason : 'end_turn';
        return { update, idle: { stopReason, ...(isRecord(update.usage) ? { usage: update.usage } : {}) } };
      }
      return { update };
    }
    if (method === 'session/request_permission') {
      if (!isRecord(params) || typeof params.sessionId !== 'string') return { violation: 'session/request_permission without sessionId' };
      if (this.protocol < 2 && (!isRecord(params.toolCall) || !Array.isArray(params.options))) {
        return { violation: 'session/request_permission without toolCall/options' };
      }
    }
    return {};
  }

  private response(frame: Record<string, unknown>): AcpWireVerdict {
    const hasResult = 'result' in frame;
    const hasError = 'error' in frame;
    if (typeof frame.id !== 'number' && typeof frame.id !== 'string') {
      return { violation: hasError ? `error response without id: ${errorMessage(frame.error)}` : 'response without id' };
    }
    if (hasResult === hasError) return { violation: `response ${frame.id} without exactly one of result/error` };
    const method = this.pending.get(String(frame.id));
    this.pending.delete(String(frame.id));
    if (!method || hasError) return {};
    const result = frame.result;
    if (method === 'initialize') {
      if (!isRecord(result) || typeof result.protocolVersion !== 'number') return { violation: 'initialize result without protocolVersion' };
      this.protocol = result.protocolVersion;
      this.negotiatedSeen = true;
      return {};
    }
    if (method === 'session/new') {
      return isRecord(result) && typeof result.sessionId === 'string' ? {} : { violation: 'session/new result without sessionId' };
    }
    if (method === 'session/prompt') {
      const key = this.protocol >= 2 ? 'messageId' : 'stopReason';
      return isRecord(result) && typeof result[key] === 'string' ? {} : { violation: `session/prompt result without ${key}` };
    }
    return {};
  }
}

function errorMessage(error: unknown): string {
  return isRecord(error) && typeof error.message === 'string' ? error.message : 'unknown';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
