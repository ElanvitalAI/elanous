import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { delimiter } from 'node:path';
import { resolveElanWorkdirContract, type ElanWorkdirParentFacts, type ElanWorkdirPolicy } from '../worker/workdir-contract.js';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { spawnCodexAppServer, type CodexAppServerClient } from '../acp/codex-app-server-client.js';
import { buildClaudeHandArgs, buildClaudeHandEnv } from '../acp/claude-hand-runner.js';
import { attachCodexHandEventAdapter, CODEX_1D_REQUEST_METHODS } from '../acp/codex-hand-event-adapter.js';
import { buildCodexApprovalResponse } from '../acp/codex-app-server-agent.js';
import type { WorkerOwnEvent } from '../worker/contract.js';

export type CliEngine = 'codex' | 'claude';
export type WorkerSessionEvent = Extract<WorkerOwnEvent, { kind: 'state' | 'result' }>;
export interface CliWorkerSession {
  readonly engine: CliEngine;
  /** A turn's terminal state and result end that turn's event sequence. */
  onEvent(cb: (event: WorkerSessionEvent) => void): () => void;
  send(text: string): Promise<void>;
  steer(text: string): Promise<void>;
  answer(allow: boolean): Promise<void>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
}

/** What one CLI worker tab speaks to: a codex app-server client or a claude stream-json stdio pair. */
export type CliWorkerSource =
  | { readonly engine: 'codex'; readonly client: CodexAppServerClient }
  | { readonly engine: 'claude'; readonly io: { readonly stdin: Writable; readonly stdout: Readable } };

/** The real child for one CLI worker tab — `codex app-server` (spawnCodexAppServer) or the official `claude` CLI in
 *  stream-json mode with stdio permission prompts (buildClaudeHandArgs/Env: own login, paid API keys scrubbed). The child
 *  lives as long as its stdin, which the session ends on done · stop · tab close · server shutdown. */
export function spawnCliWorkerSource(engine: CliEngine, cwd: string): CliWorkerSource {
  if (engine === 'codex') return { engine, client: spawnCodexAppServer({ cwd }).client };
  const child = spawn('claude', buildClaudeHandArgs({ prompt: '', interactiveControl: true }), { cwd, env: buildClaudeHandEnv(process.env), stdio: ['pipe', 'pipe', 'pipe'] });
  child.on('error', () => {}); // a missing binary closes stdout, and the session reports failed
  child.stdin.on('error', () => {});
  child.stderr.resume();
  return { engine, io: { stdin: child.stdin, stdout: child.stdout } };
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const done = (): WorkerSessionEvent[] => [{ kind: 'state', state: 'done' }, { kind: 'result', ok: true }];
const failed = (): WorkerSessionEvent[] => [{ kind: 'state', state: 'failed' }, { kind: 'result', ok: false }];
function fanout() {
  const listeners = new Set<(event: WorkerSessionEvent) => void>();
  return {
    on(cb: (event: WorkerSessionEvent) => void) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    emit(events: WorkerSessionEvent[]) { for (const event of events) for (const cb of listeners) cb(event); },
  };
}

// No protocol-supplied strings are copied into worker events: even a method or subtype can contain a secret.
export function codexHandEventToWorker(kind: string, payload: unknown): WorkerSessionEvent[] {
  switch (kind) {
    case 'turn.started': case 'request.resolved': return [{ kind: 'state', state: 'working' }];
    case 'request.opened': return [{ kind: 'state', state: 'needs-approval' }];
    case 'turn.mapping_error': return failed();
    case 'turn.terminal': return record(payload) && payload.status === 'completed' ? done() : failed();
    default: return [];
  }
}

export async function openCodexWorkerSession(client: CodexAppServerClient, opts: { cwd?: string } = {}): Promise<CliWorkerSession> {
  const out = fanout();
  let turnId = '';
  let nextApproval = 0;
  const approvals: Array<{ method: string; permissions?: Record<string, unknown>; settle: (result: unknown) => void }> = [];
  const bridge = attachCodexHandEventAdapter(client, (kind, payload) => {
    const p = record(payload) ? payload : {};
    if (kind === 'turn.started' && record(p.params) && record(p.params.turn) && typeof p.params.turn.id === 'string') turnId = p.params.turn.id;
    if (kind === 'turn.terminal') turnId = '';
    out.emit(codexHandEventToWorker(kind, payload));
  });
  const unsubs = [...CODEX_1D_REQUEST_METHODS].map(method => client.setServerRequestHandler(method, params => new Promise(resolve => {
    const id = ++nextApproval;
    const permissions = record(params) && record(params.permissions) ? params.permissions : undefined;
    approvals.push({ method, permissions, settle: result => { bridge.adapter.requestResolved(id, method, result); resolve(result); } });
    bridge.adapter.requestOpened(id, method, undefined);
  })));
  const offExit = client.onExit(() => out.emit(failed()));
  let threadId: string;
  try {
    await client.request('initialize', {
      clientInfo: { name: 'elanous', version: '0.x' },
      capabilities: { experimentalApi: true },
    });
    const started = await client.request<object, { thread?: { id?: unknown } }>('thread/start', opts.cwd ? { cwd: opts.cwd } : {});
    if (typeof started?.thread?.id !== 'string') throw new Error('codex thread/start returned no thread id');
    threadId = started.thread.id;
  } catch (error) {
    offExit();
    for (const unsub of unsubs) unsub();
    bridge.dispose();
    throw error;
  }
  const input = (text: string) => [{ type: 'text', text }];
  return {
    engine: 'codex', onEvent: out.on,
    async send(text) {
      const res = await client.request<object, { turn?: { id?: unknown } }>('turn/start', { threadId, input: input(text) });
      if (!turnId && typeof res?.turn?.id === 'string') turnId = res.turn.id;
    },
    async steer(text) {
      if (!turnId) throw new Error('no-active-turn');
      await client.request('turn/steer', { threadId, expectedTurnId: turnId, input: input(text) });
    },
    async answer(allow) {
      const approval = approvals.shift();
      if (!approval) throw new Error('no-open-approval');
      approval.settle(buildCodexApprovalResponse(approval.method, allow, { requestedPermissions: approval.permissions }));
    },
    async interrupt() { if (turnId) await client.request('turn/interrupt', { threadId, turnId }); },
    async close() {
      offExit();
      for (const approval of approvals.splice(0)) approval.settle(buildCodexApprovalResponse(approval.method, false));
      for (const unsub of unsubs) unsub();
      bridge.dispose();
      await client.close();
    },
  };
}

export function claudeStreamLineToWorker(line: unknown): { events: WorkerSessionEvent[]; approval?: { requestId: string; input: unknown } } {
  if (!record(line)) return { events: [] };
  if (line.type === 'system' && line.subtype === 'init') return { events: [{ kind: 'state', state: 'working' }] };
  if (line.type === 'control_request' && typeof line.request_id === 'string' && record(line.request) && line.request.subtype === 'can_use_tool') {
    return { events: [{ kind: 'state', state: 'needs-approval' }], approval: { requestId: line.request_id, input: line.request.input } };
  }
  if (line.type === 'result') return { events: line.subtype === 'success' && line.is_error !== true ? done() : failed() };
  return { events: [] };
}

export function openClaudeStreamWorkerSession(io: { stdin: Writable; stdout: Readable }): CliWorkerSession {
  const out = fanout();
  const approvals: Array<{ requestId: string; input: unknown }> = [];
  let running = false;
  let terminal = false;
  let closed = false;
  let nextControl = 0;
  const write = (frame: unknown) => new Promise<void>((resolve, reject) => {
    io.stdin.write(`${JSON.stringify(frame)}\n`, error => error ? reject(new Error('claude stdin write failed')) : resolve());
  });
  const rl = createInterface({ input: io.stdout, crlfDelay: Infinity });
  rl.on('line', raw => {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return; }
    const result = claudeStreamLineToWorker(parsed);
    if (result.approval) approvals.push(result.approval);
    if (record(parsed) && parsed.type === 'result') { running = false; terminal = true; }
    out.emit(result.events);
  });
  rl.on('close', () => {
    if (closed || terminal) return;
    terminal = true;
    running = false;
    out.emit(failed());
  });
  const user = (text: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
  return {
    engine: 'claude', onEvent: out.on,
    async send(text) { terminal = false; await write(user(text)); running = true; },
    async steer(text) { if (!running) throw new Error('no-active-turn'); await write(user(text)); },
    async answer(allow) {
      const open = approvals.shift();
      if (!open) throw new Error('no-open-approval');
      const response = allow ? { behavior: 'allow', updatedInput: open.input } : { behavior: 'deny', message: 'denied by operator' };
      await write({ type: 'control_response', response: { subtype: 'success', request_id: open.requestId, response } });
      // The peer can finish the turn before the approval write callback runs.
      if (!terminal && !closed) out.emit([{ kind: 'state', state: 'working' }]);
    },
    async interrupt() { if (running) await write({ type: 'control_request', request_id: `int-${++nextControl}`, request: { subtype: 'interrupt' } }); },
    async close() { closed = true; rl.close(); approvals.length = 0; io.stdin.end(); },
  };
}

// Capture this installation when the mission starts. The resulting shim argv
// names the versioned entry so a later attempt cannot follow the current link.
export function resolvePinnedMissionWorker(facts: ElanWorkdirParentFacts, policy: ElanWorkdirPolicy) {
  return resolveElanWorkdirContract({
    ...facts, runtimeRoot: realpathSync(facts.runtimeRoot), installedEln: null,
  }, policy);
}

export const MISSION_PINNED_ELN_BIN = 'ELANOUS_MISSION_PINNED_ELN_BIN_DIR';

export function applyMissionWorkerPin(env: Record<string, string>, base: Readonly<Record<string, string | undefined>>, agent?: string): void {
  const binDir = base[MISSION_PINNED_ELN_BIN];
  if (!binDir || (agent !== 'codex' && agent !== 'agy' && agent !== 'grok')) return;
  env.PATH = [binDir, ...(env.PATH ?? '').split(delimiter).filter(dir => dir && dir !== binDir)].join(delimiter);
  env.ELANOUS_ELN_BIN_DIR = binDir;
}
