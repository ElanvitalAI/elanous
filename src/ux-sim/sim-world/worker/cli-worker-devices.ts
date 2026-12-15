import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { CodexAppServerClient } from '../../../acp/codex-app-server-client.js';

export interface FakeCliDevice {
  readonly sends: string[];
  readonly steers: string[];
  readonly approvals: string[];
  readonly approvalResponses: unknown[];
  readonly interrupts: number;
}
const line = (stream: PassThrough, frame: unknown) => { stream.write(`${JSON.stringify(frame)}\n`); };
const text = (input: unknown): string => Array.isArray(input) ? input.map(part => (part as { text?: unknown })?.text).filter(part => typeof part === 'string').join('') : '';

/** `holdTurnAfterApproval`: an accepted approval keeps the turn running (as a real tool call does) and the next steer ends it. */
export function createFakeCodexAppServer(sentinel: string, approvalMethod = 'item/commandExecution/requestApproval', opts: { holdTurnAfterApproval?: boolean } = {}): { client: CodexAppServerClient; device: FakeCliDevice } {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const device = { sends: [] as string[], steers: [] as string[], approvals: [] as string[], approvalResponses: [] as unknown[], interrupts: 0 };
  let turn = '';
  let accepted = false;
  let initialized = false;
  let count = 0;
  const threadId = 'fake-thread';
  const complete = () => {
    if (!turn) return;
    const id = turn; turn = '';
    line(stdout, { jsonrpc: '2.0', method: 'turn/completed', params: { threadId, turn: { id, status: 'completed' } } });
  };
  createInterface({ input: stdin }).on('line', raw => {
    const msg = JSON.parse(raw) as { id?: string | number; method?: string; params?: Record<string, unknown>; result?: { decision?: string } };
    if (!msg.method && msg.id !== undefined) {
      device.approvalResponses.push(msg.result);
      device.approvals.push(msg.result?.decision ?? '');
      if (msg.result?.decision === 'accept') { if (opts.holdTurnAfterApproval) accepted = true; else complete(); }
      return;
    }
    switch (msg.method) {
      case 'initialize':
        initialized = true;
        line(stdout, { jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'thread/start':
        if (!initialized) {
          line(stdout, { jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'not initialized' } });
          break;
        }
        line(stdout, { jsonrpc: '2.0', id: msg.id, result: { thread: { id: threadId } } });
        line(stdout, { jsonrpc: '2.0', method: 'account/updated', params: { accessToken: sentinel } });
        break;
      case 'turn/start':
        device.sends.push(text(msg.params?.input)); turn = `fake-turn-${++count}`;
        line(stdout, { jsonrpc: '2.0', id: msg.id, result: { turn: { id: turn } } });
        line(stdout, { jsonrpc: '2.0', method: 'turn/started', params: { threadId, turn: { id: turn } } });
        line(stdout, { jsonrpc: '2.0', id: `approval-${count}`, method: approvalMethod, params: { threadId, turnId: turn, secret: sentinel, permissions: { network: { enabled: true } } } });
        break;
      case 'turn/steer':
        device.steers.push(text(msg.params?.input)); line(stdout, { jsonrpc: '2.0', id: msg.id, result: {} });
        if (accepted) { accepted = false; complete(); }
        break;
      case 'turn/interrupt':
        device.interrupts++; line(stdout, { jsonrpc: '2.0', id: msg.id, result: {} }); break;
    }
  });
  return { client: new CodexAppServerClient({ stdin, stdout, requestTimeoutMs: 5000 }), device };
}

export function createFakeClaudeStream(sentinel: string): { stdin: PassThrough; stdout: PassThrough; device: FakeCliDevice } {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const device = { sends: [] as string[], steers: [] as string[], approvals: [] as string[], approvalResponses: [] as unknown[], interrupts: 0 };
  let running = false;
  createInterface({ input: stdin }).on('line', raw => {
    const msg = JSON.parse(raw) as { type?: string; message?: { content?: unknown }; request?: { subtype?: string }; response?: { response?: { behavior?: string } } };
    if (msg.type === 'user') {
      if (running) { device.steers.push(text(msg.message?.content)); return; }
      running = true; device.sends.push(text(msg.message?.content));
      line(stdout, { type: 'system', subtype: 'init', secret: sentinel });
      line(stdout, { type: 'control_request', request_id: 'fake-approval', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { secret: sentinel } } });
    } else if (msg.type === 'control_response') {
      device.approvals.push(msg.response?.response?.behavior ?? '');
      if (msg.response?.response?.behavior === 'allow') { running = false; line(stdout, { type: 'result', subtype: 'success', is_error: false }); }
    } else if (msg.type === 'control_request' && msg.request?.subtype === 'interrupt') device.interrupts++;
  });
  return { stdin, stdout, device };
}
