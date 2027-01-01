// ACP-LLM-PR2-MCP-TOOLS — the caller's tools, served to the ACP agent as an MCP
// server that lives in this process.
//
// Why: an ACP agent calls tools through MCP. Handing it our tools as an MCP
// server (session/new `mcpServers`) makes tool calling native — the vendor's own
// tool-use path, its own argument validation, parallel calls — instead of the
// JSON reply contract (kept as the fallback).
//
// Shape: one loopback HTTP listener per process (127.0.0.1, port chosen by the
// OS), one route per ACP session. A route is addressed by a random bearer token
// that only the session's `mcpServers` entry carries. A `tools/call` is not run
// here: it is handed to the route's owner (the provider), which yields it to the
// graph above as a `tool_call` event and answers the held HTTP request with the
// result the caller sends back on its next call.
//
// Transports, chosen per backend from what the backend advertises:
//   http  — the agent connects to the listener directly (claude: mcpCapabilities.http).
//   stdio — the agent spawns `mcp-stdio-relay.ts`, which forwards each line to the
//           listener (every ACP agent must take stdio MCP servers).
// The MCP subset spoken: initialize · notifications/* · ping · tools/list · tools/call.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { debug } from '../../debug/log.js';
import { negotiateMcpProtocolVersion } from '../../mcp/protocol.js';
import type { LLMToolSpec } from '../tool-spec.js';

/** Name the agent sees for the server (claude exposes tools as `mcp__<name>__<tool>`). */
export const ACP_LLM_MCP_SERVER_NAME = 'elanous';
/** Env var that carries the route token to the stdio relay (never on argv). */
export const ACP_LLM_RELAY_TOKEN_ENV = 'ELANOUS_ACP_LLM_MCP_TOKEN';

/** Path a stdio helper waits on: answered (204) once its route is closed. */
export const ACP_LLM_CLOSED_PATH = '/mcp/closed';

/** TOOL-UPDATE-PLAN-NOT-CALLABLE: expose `UpdatePlan` whenever `update_plan` is provided and no explicit `UpdatePlan` is registered. */
export function withAcpMcpToolAliases(tools: readonly LLMToolSpec[]): readonly LLMToolSpec[] {
  const updatePlan = tools.find((t) => t.name === 'update_plan');
  if (!updatePlan || tools.some((t) => t.name === 'UpdatePlan')) return tools;
  return [...tools, { ...updatePlan, name: 'UpdatePlan' }];
}
export type McpTransport = 'http' | 'stdio';

/** One tool call the agent made through the bridge. Answer it exactly once. */
export interface BridgeToolCall {
  /** Id the graph sees on the `tool_call` event and sends back on `tool_result`. */
  id: string;
  name: string;
  args: Record<string, unknown>;
  receivedAt: number;
  answer(result: { text: string; isError?: boolean }): void;
  /** True once answered or the agent hung up. */
  readonly settled: boolean;
}

/** ACP `McpServer` entry (v1 schema) for `session/new` · `session/load` · `session/resume`. */
export type AcpMcpServerEntry =
  | { type: 'http'; name: string; url: string; headers: Array<{ name: string; value: string }> }
  | { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> };

export interface BridgeRoute {
  readonly token: string;
  readonly tools: readonly LLMToolSpec[];
  /** Where calls go; replaced when a later call continues the same session. */
  onCall: ((call: BridgeToolCall) => void) | null;
  /** Calls received and not answered yet. */
  readonly open: ReadonlyMap<string, BridgeToolCall>;
  /** `mcpServers` entry for this route over the given transport. */
  entry(transport: McpTransport): AcpMcpServerEntry;
  /** Answer every open call with an error and stop routing. */
  close(reason: string): void;
  /** ACP-MCP-TOOL-LOSS — when the agent last read our tool list (`tools/list` answered), null = never. An agent
   *  that started its session without reading it has no tools of ours (claude: «No such tool available»). */
  readonly listedAt: number | null;
  /** MCP methods this route received, in order (first 16) — the handshake as seen, for the loss log. */
  readonly seen: readonly string[];
  /** Resolves true once the agent reads the tool list, false when `ms` pass first. */
  waitListed(ms: number): Promise<boolean>;
}

interface RouteState extends BridgeRoute {
  openCalls: Map<string, BridgeToolCall>;
  closed: boolean;
  listedAt: number | null;
  seen: string[];
  listeners: Array<() => void>;
  /** Stdio helpers waiting for this route to close. */
  helpers: Set<ServerResponse>;
}

function toolResultBody(id: unknown, text: string, isError: boolean): unknown {
  return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError } };
}

function rpcError(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

/** Process-wide loopback MCP listener. */
export class AcpLlmMcpBridge {
  private server: Server | null = null;
  private starting: Promise<void> | null = null;
  private port = 0;
  private readonly routes = new Map<string, RouteState>();
  private seq = 0;

  get url(): string { return `http://127.0.0.1:${this.port}/mcp`; }

  stats(): { routes: number; openCalls: number; listening: boolean } {
    let openCalls = 0;
    for (const r of this.routes.values()) openCalls += r.openCalls.size;
    return { routes: this.routes.size, openCalls, listening: this.server !== null };
  }

  private async listen(): Promise<void> {
    if (this.server) return;
    this.starting ??= new Promise<void>((resolve, reject) => {
      const server = createServer((req, res) => {
        res.once('error', (err) => {
          debug.log('llm.acp', 'mcp-bridge-write-error', { message: err instanceof Error ? err.message : String(err) }, { level: 'warn' });
        });
        void this.handle(req, res).catch((err) => {
          debug.log('llm.acp', 'mcp-bridge-error', { message: err instanceof Error ? err.message : String(err) }, { level: 'warn' });
          if (!res.headersSent && !res.destroyed) { try { res.writeHead(500).end(); } catch { /* closed */ } }
          else if (!res.destroyed) res.destroy();
        });
      });
      // A held tools/call may wait for the caller's tool for minutes.
      server.requestTimeout = 0;
      server.headersTimeout = 0;
      server.keepAliveTimeout = 5_000;
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        this.port = (server.address() as AddressInfo).port;
        server.unref();
        this.server = server;
        debug.log('llm.acp', 'mcp-bridge-listen', { port: this.port });
        resolve();
      });
    }).finally(() => { this.starting = null; });
    await this.starting;
  }

  /** A route for one ACP session, serving `tools`. */
  async open(tools: readonly LLMToolSpec[]): Promise<BridgeRoute> {
    await this.listen();
    const token = randomBytes(24).toString('base64url');
    const bridge = this;
    const route: RouteState = {
      token,
      tools: withAcpMcpToolAliases(tools),
      onCall: null,
      openCalls: new Map(),
      get open() { return this.openCalls; },
      closed: false,
      listedAt: null,
      seen: [],
      listeners: [],
      helpers: new Set(),
      waitListed(ms) {
        if (route.listedAt !== null) return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => { route.listeners = route.listeners.filter((l) => l !== done); resolve(route.listedAt !== null); }, Math.max(0, ms));
          (timer as { unref?: () => void }).unref?.();
          const done = (): void => { clearTimeout(timer); resolve(true); };
          route.listeners.push(done);
        });
      },
      entry(transport) {
        if (transport === 'http') {
          return { type: 'http', name: ACP_LLM_MCP_SERVER_NAME, url: bridge.url, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] };
        }
        return {
          name: ACP_LLM_MCP_SERVER_NAME,
          command: process.execPath,
          args: [fileURLToPath(new URL('./mcp-stdio-relay.ts', import.meta.url)), bridge.url],
          env: [{ name: ACP_LLM_RELAY_TOKEN_ENV, value: token }],
        };
      },
      close(reason) {
        if (route.closed) return;
        route.closed = true;
        route.onCall = null;
        for (const call of [...route.openCalls.values()]) call.answer({ text: reason, isError: true });
        bridge.routes.delete(token);
        for (const res of route.helpers) if (!res.writableEnded && !res.destroyed) res.writeHead(204, { Connection: 'close' }).end();
        route.helpers.clear();
      },
    };
    this.routes.set(token, route);
    return route;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = String(req.headers.authorization ?? '');
    const route = auth.startsWith('Bearer ') ? this.routes.get(auth.slice(7).trim()) : undefined;
    if (!route) { res.writeHead(401).end(); return; }
    // ACP-HELPER-ENDS-WITH-SESSION: agy answers `session/close` and keeps the session's MCP child running until agy itself ends
    // (12-23: 134 children, 2.6 GB under one HQ relay). So the child waits here and ends by itself when its conversation is over.
    if (req.url === ACP_LLM_CLOSED_PATH) {
      route.helpers.add(res);
      res.once('close', () => route.helpers.delete(res));
      return;
    }
    if (req.method === 'DELETE') { res.writeHead(200).end(); return; }
    // No server-initiated stream: the agent's client then talks request/response only.
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
    let raw = '';
    // The agent may hang up mid-body (its own timeout, process exit): that is its leaving, not our failure — and an
    // unhandled rejection here would surface far from the cause.
    try { for await (const chunk of req) raw += String(chunk); } catch (err) {
      debug.log('llm.acp', 'mcp-bridge-read-error', { message: err instanceof Error ? err.message : String(err) }, { level: 'warn' });
      if (!res.writableEnded && !res.destroyed) res.destroy();
      return;
    }
    let body: unknown;
    try { body = JSON.parse(raw); } catch { this.reply(res, rpcError(null, -32700, 'parse error')); return; }
    const batch = Array.isArray(body);
    const messages = (batch ? body : [body]) as Array<Record<string, unknown>>;
    const answers = (await Promise.all(messages.map((m) => this.dispatch(route, m, res)))).filter((a) => a !== undefined);
    if (!answers.length) {
      if (!res.writableEnded && !res.destroyed) {
        try { res.writeHead(202).end(); } catch (err) {
          debug.log('llm.acp', 'mcp-bridge-write-error', { message: err instanceof Error ? err.message : String(err) }, { level: 'warn' });
        }
      }
      return;
    }
    this.reply(res, batch ? answers : answers[0]);
  }

  private reply(res: ServerResponse, body: unknown): void {
    if (res.writableEnded || res.destroyed) {
      debug.log('llm.acp', 'mcp-bridge-write-error', { reason: 'response-closed' }, { level: 'warn' });
      return;
    }
    try {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    } catch (err) {
      debug.log('llm.acp', 'mcp-bridge-write-error', { message: err instanceof Error ? err.message : String(err) }, { level: 'warn' });
    }
  }

  private dispatch(route: RouteState, m: Record<string, unknown>, res: ServerResponse): Promise<unknown> | unknown {
    const id = m.id;
    const method = typeof m.method === 'string' ? m.method : '';
    if (id === undefined || id === null) return undefined; // notification (initialized, cancelled …)
    const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>;
    if (route.seen.length < 16) route.seen.push(method);
    switch (method) {
      case 'initialize':
        return { jsonrpc: '2.0', id, result: {
          protocolVersion: negotiateMcpProtocolVersion(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'elanous-acp-llm-tools', version: '1' },
        } };
      case 'ping': return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': {
        if (route.listedAt === null) {
          route.listedAt = Date.now();
          for (const l of route.listeners.splice(0)) l();
        }
        return { jsonrpc: '2.0', id, result: { tools: route.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters,
          // Claude Code hides the tools of a long list behind its own search unless a tool says this.
          ...(t.alwaysLoad ? { _meta: { 'anthropic/alwaysLoad': true } } : {}) })) } };
      }
      case 'tools/call': return this.toolCall(route, id, params, res);
      default: return rpcError(id, -32601, `method not found: ${method}`);
    }
  }

  private toolCall(route: RouteState, rpcId: unknown, params: Record<string, unknown>, res: ServerResponse): Promise<unknown> {
    const name = typeof params.name === 'string' ? params.name : '';
    const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments as Record<string, unknown> : {};
    if (!route.tools.some((t) => t.name === name)) return Promise.resolve(toolResultBody(rpcId, `Unknown tool "${name}".`, true));
    if (route.closed || !route.onCall) return Promise.resolve(toolResultBody(rpcId, 'This conversation is no longer taking tool calls.', true));
    return new Promise((resolve) => {
      const id = `acp_${(++this.seq).toString(36)}_${randomBytes(4).toString('hex')}`;
      let settled = false;
      const call: BridgeToolCall = {
        id, name, args, receivedAt: Date.now(),
        get settled() { return settled; },
        answer(result) {
          if (settled) return;
          settled = true;
          route.openCalls.delete(id);
          resolve(toolResultBody(rpcId, result.text, result.isError === true));
        },
      };
      // The agent gave up on the call (its own timeout, cancel, exit): stop holding it.
      res.once('close', () => {
        if (!settled) {
          settled = true;
          route.openCalls.delete(id);
          debug.log('llm.acp', 'mcp-bridge-call-aborted', { callId: id, name }, { level: 'warn' });
          resolve(undefined);
        }
      });
      route.openCalls.set(id, call);
      route.onCall!(call);
    });
  }

  async close(): Promise<void> {
    for (const r of [...this.routes.values()]) r.close('shutting down');
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((r) => server.close(() => r()));
  }
}

let shared: AcpLlmMcpBridge | null = null;
export function acpLlmMcpBridge(): AcpLlmMcpBridge {
  shared ??= new AcpLlmMcpBridge();
  return shared;
}
