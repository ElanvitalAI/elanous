// Fake ACP server (sim device · HAND-ADAPTER-ACP) — stdio NDJSON JSON-RPC, scriptable by env.
// Speaks one of the two shapes the pinned @agentclientprotocol/sdk knows:
//   ACP_FAKE_SHAPE=v1  — PROTOCOL_VERSION 1: initialize answers 1 even when 2 is offered
//                        (negotiation falls back) · the turn ends with the prompt result { stopReason, usage }.
//   ACP_FAKE_SHAPE=v2  — the SDK's draft `experimental/v2`: answers 2 (also when only 1 is offered —
//                        a v2-only peer) · `info`/`capabilities` keys · chunks carry messageId ·
//                        tool_call_update only · plan_update · the prompt result is an ack { messageId }
//                        and the turn ends with state_update idle { stopReason, usage }.
//   ACP_FAKE_EXTRA=1   — unknown fields on every frame / params / update / content / result, plus one
//                        unknown update kind and one unknown notification method.
//   ACP_FAKE_DROP=<field> — drop one required field (see DROPS below).
//   ACP_FAKE_REFUSE_V2=1 — answer `initialize { protocolVersion: 2 }` with -32602 (a v1 peer that
//                        rejects the newer offer instead of answering 1).
// The same turn in both shapes: one tool read, a two-entry plan, the text in two chunks, usage.
const shape = process.env.ACP_FAKE_SHAPE === 'v2' ? 'v2' : 'v1';
const extra = process.env.ACP_FAKE_EXTRA === '1';
const drop = process.env.ACP_FAKE_DROP ?? '';
const refuseV2 = process.env.ACP_FAKE_REFUSE_V2 === '1';

/** Fields a test may drop. `rpc.*` act on the session/prompt response frame. */
export const DROPS = [
  'init.protocolVersion', 'new.sessionId', 'update.sessionId', 'update.update', 'update.sessionUpdate',
  'chunk.content', 'chunk.messageId', 'tool.toolCallId', 'usage.used', 'state.state',
  'prompt.stopReason', 'prompt.messageId', 'rpc.jsonrpc', 'rpc.id', 'rpc.result',
] as const;

const SID = 'fake-shape-session-1';
const MSG = 'fake-shape-msg-1';
const FUTURE = { x_future_field: { nested: [1, 'two'] }, x_future_flag: true };

type Frame = Record<string, unknown>;
const send = (frame: Frame): void => { process.stdout.write(`${JSON.stringify(extra ? { ...frame, ...FUTURE } : frame)}\n`); };
const more = <T extends Frame>(o: T): T => (extra ? { ...o, ...FUTURE } : o);
const without = (o: Frame, key: string): Frame => { const copy = { ...o }; delete copy[key]; return copy; };

function update(u: Frame): void {
  let up: Frame = more(u);
  const kind = String(u.sessionUpdate);
  if (drop === 'update.sessionUpdate' && kind.endsWith('message_chunk')) up = without(up, 'sessionUpdate');
  if (drop === 'chunk.content' && kind === 'agent_message_chunk') up = without(up, 'content');
  if (drop === 'chunk.messageId' && kind === 'agent_message_chunk') up = without(up, 'messageId');
  if (drop === 'tool.toolCallId' && kind.startsWith('tool_call')) up = without(up, 'toolCallId');
  if (drop === 'usage.used' && kind === 'usage_update') up = without(up, 'used');
  if (drop === 'state.state' && kind === 'state_update') up = without(up, 'state');
  let params: Frame = more({ sessionId: SID, update: up });
  if (drop === 'update.sessionId') params = without(params, 'sessionId');
  if (drop === 'update.update') params = without(params, 'update');
  send({ jsonrpc: '2.0', method: 'session/update', params });
}

const text = (t: string): Frame => more({ type: 'text', text: t });
const chunk = (t: string): Frame => ({ sessionUpdate: 'agent_message_chunk', content: text(t), ...(shape === 'v2' ? { messageId: MSG } : {}) });
const usage = { inputTokens: 1200, outputTokens: 34, totalTokens: 1234 };

function respond(id: unknown, result: Frame, kind: 'prompt' | 'other' = 'other'): void {
  let frame: Frame = { jsonrpc: '2.0', id, result: more(result) };
  if (kind === 'prompt') {
    if (drop === 'rpc.jsonrpc') frame = without(frame, 'jsonrpc');
    if (drop === 'rpc.id') frame = without(frame, 'id');
    if (drop === 'rpc.result') frame = without(frame, 'result');
  }
  send(frame);
}

function turn(id: unknown): void {
  if (shape === 'v2') update({ sessionUpdate: 'state_update', state: 'running' });
  if (extra) update({ sessionUpdate: 'x_future_update_kind', payload: { anything: 1 } });
  if (extra) send({ jsonrpc: '2.0', method: '_x_future/notice', params: { sessionId: SID } });
  update({ sessionUpdate: 'agent_thought_chunk', content: text('Reading the file.'), ...(shape === 'v2' ? { messageId: 'thought-1' } : {}) });
  if (shape === 'v1') {
    update({ sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'Read README.md', kind: 'read', status: 'in_progress', rawInput: more({ path: 'README.md' }) });
  } else {
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', title: 'Read README.md', kind: 'read', status: 'in_progress', rawInput: more({ path: 'README.md' }) });
  }
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed' });
  const entries = [more({ content: 'read', priority: 'medium', status: 'completed' }), more({ content: 'answer', priority: 'medium', status: 'in_progress' })];
  if (shape === 'v1') update({ sessionUpdate: 'plan', entries });
  else update({ sessionUpdate: 'plan_update', plan: more({ type: 'items', planId: 'plan-1', entries }) });
  update(chunk('The README opens '));
  update(chunk('with the brand mark.'));
  if (shape === 'v2') update({ sessionUpdate: 'agent_message', messageId: MSG, content: [text('The README opens with the brand mark.')] });
  update({ sessionUpdate: 'usage_update', used: 4096, size: 200000 });
  if (shape === 'v1') {
    const result: Frame = { stopReason: 'end_turn', usage: more(usage) };
    respond(id, drop === 'prompt.stopReason' ? without(result, 'stopReason') : result, 'prompt');
    return;
  }
  const ack: Frame = { messageId: 'user-msg-1' };
  respond(id, drop === 'prompt.messageId' ? without(ack, 'messageId') : ack, 'prompt');
  update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', usage: more(usage) });
}

function initialize(id: unknown, params: Frame): void {
  const offered = typeof params.protocolVersion === 'number' ? params.protocolVersion : 1;
  if (refuseV2 && offered >= 2) {
    send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unsupported protocolVersion ${offered}` } });
    return;
  }
  const version = shape === 'v2' ? 2 : 1;
  const caps = more({ loadSession: false, promptCapabilities: more({ image: false, audio: false, embeddedContext: false }) });
  const info = more({ name: 'fake-acp-shape-server', version: '0.0.0' });
  const result: Frame = shape === 'v2'
    ? { protocolVersion: version, info, capabilities: caps, authMethods: [] }
    : { protocolVersion: version, agentInfo: info, agentCapabilities: caps, authMethods: [] };
  respond(id, drop === 'init.protocolVersion' ? without(result, 'protocolVersion') : result);
}

let buffer = '';
process.stdin.on('data', (data: Buffer) => {
  buffer += data.toString('utf8');
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\n');
    if (!line) continue;
    const message = JSON.parse(line) as { id?: unknown; method?: string; params?: Frame };
    if (message.method === 'initialize') initialize(message.id, message.params ?? {});
    else if (message.method === 'session/new') {
      const result: Frame = { sessionId: SID };
      respond(message.id, drop === 'new.sessionId' ? without(result, 'sessionId') : result);
    } else if (message.method === 'session/prompt') turn(message.id);
  }
});
process.stdin.on('end', () => process.exit(0));
