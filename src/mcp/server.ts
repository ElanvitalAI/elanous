// ── Minimal MCP stdio server (Track I) ──
//
// Exposes the elanous ToolRuntime registry to external MCP clients via
// stdin/stdout JSON-RPC. This is a focused implementation — it does
// not depend on @modelcontextprotocol/sdk to keep the footprint
// small; we speak the narrow subset of MCP that tool consumers need:
//
//   initialize           → capabilities handshake
//   tools/list           → enumerate runtimes with MCP surface
//   tools/call           → dispatch a single tool by name
//   notifications/*      → ignored (we don't expect any)
//
// Transport: stdio with line-delimited JSON-RPC 2.0 messages (no
// Content-Length framing — matches Claude Code's stdio MCP client
// expectation). Each request/response is one JSON object per line.
//
// Design: the server is a PURE function of (registry, context) — no
// global state, no singleton, so tests can spin up multiple in a
// single process. `startMcpStdioServer()` is the convenience entry
// point that pipes to process.stdin / process.stdout.

import type { BrowserDoorDeps } from '../cli/browser-door.js';
import type { ToolRuntime, ToolSurface, ToolRunResult } from '../tool-runtime/types.js';
import { isPaidStudioTool } from '../kit/studio-mcp/paid-policy.js';
import { dispatchToolByName, listToolRuntimes, getToolRuntime } from '../tool-runtime/registry.js';
import { BUILTIN_CLI_TOOLS } from '../tool-runtime/builtin-cli-tools.js';
import { findNativeTool } from '../native-tool-catalog.js';
import { browserGroup, browserNames, desktopBrowserNames, harnessBrowserGroup } from './browser-group.js';
import { browserRunContext } from '../browser-world/receipts.js';
import { estimateTokens } from '../tokens.js';
import { debug } from '../debug/log.js';
import { buildCliAgentTools } from '../cli/agent-cli.js';
import { getUserConfig } from '../user-config/reader.js';
import type { TokenScope } from '../auth/scope.js';
import { isToolAllowedForScope } from '../nexus/api/mcp-public-allowlist.js';
import { normalizeRunId } from '../harness/harness-space.js';
import { emitProxyCallIntent, type McpCallOrigin } from './proxy-call-intent.js';

// CHAIN-CUT-1: the proxy-call intent lives in a small module so the REST shim (nexus/api/meta-api.ts) does not import
// this server (and through it the tool-runtime registration barrel). Re-exported unchanged.
export { emitProxyCallIntent, type McpCallOrigin } from './proxy-call-intent.js';

import type { JsonRpcRequest, JsonRpcResponse } from './protocol.js';
import { negotiateMcpProtocolVersion } from './protocol.js';
import {
  invokeInboundMcpGraphTrigger,
  isMcpTriggerToolName,
  mcpTriggerToolDescriptors,
  resolveVerifiedMcpPat,
  type McpServerTriggerContext,
} from './mcp-trigger.js';

export {
  MCP_PROTOCOL_VERSION_LATEST,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  negotiateMcpProtocolVersion,
  type McpSupportedProtocolVersion,
} from './protocol.js';

const SERVER_INFO = { name: 'elanous-agent', version: '0.1.0' };

// ─── Handler ─────────────────────────────────────────────────────

export interface McpServerContext {
  /** Which elanous surface the remote caller is authenticated as.
   *  Drives listToolRuntimes filter + ctx.surface at dispatch.
   *  Default 'mcp' so tools intended for MCP (catalog surface
   *  contains 'mcp') show up. */
  surface?: ToolSurface;
  /** Trusted harness binding: expose only the shared desktop browser door. */
  browserMode?: 'desktop';
  /** PFC capture seam origin tag (Post-Closure FU · 2026-05-13). The
   *  outermost transport sets this when handing the request in:
   *    • mcp-http   — POST /v1/mcp   (Streamable HTTP transport)
   *    • mcp-stdio  — `elanous mcp serve` stdio JSON-RPC
   *    • rest       — POST /v1/tools/<id>/call (REST shim)
   *  `tools/call` flips the per-call user-intent emit with this tag
   *  so the Patcher / KGS can distinguish where the call originated.
   *  Unset = emit is skipped (preserves backward-compat for any caller
   *  not yet origin-aware). */
  origin?: McpCallOrigin;
  /** Filled from `initialize.params.clientInfo.name` on a stdio
   *  connection; forwarded to tools as `ctx.mcpClient`. */
  clientName?: string;
  /** Authenticated HTTP token scope; absent on stdio and other trusted transports. */
  tokenScope?: TokenScope;
  /** Seat bound by the trusted host/transport; never read from a tool call. */
  authenticatedSeat?: string;
  /** Inbound MCP graph trigger context (`graph.event` / `graph.run` · PAT gateway auth · risk class · first-firing gate). */
  mcpTrigger?: McpServerTriggerContext;
  /** Optional world-ledger host selection and remote verb transport for MCP browser calls. */
  browser?: BrowserDoorDeps;
}

/** Accept only an already-safe run identifier from standard MCP params._meta. */
function mcpRunId(params: Record<string, unknown> | undefined): string | undefined {
  const meta = params?._meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  const value = (meta as Record<string, unknown>).elanousRunId;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return undefined;
  const normalized = normalizeRunId(value);
  return normalized === value ? value : undefined;
}

function isAsideMcpClient(clientName: string | undefined): boolean {
  return clientName?.trim().toLowerCase() === 'aside';
}

function logAsideRunIdDrop(toolName: string, params: Record<string, unknown> | undefined): void {
  const meta = params?._meta;
  const raw = meta && typeof meta === 'object' && !Array.isArray(meta)
    ? (meta as Record<string, unknown>).elanousRunId
    : undefined;
  const reason = typeof raw !== 'string'
    ? 'missing-or-non-string'
    : !/^[A-Za-z0-9_-]{1,64}$/.test(raw)
      ? 'invalid-format'
      : normalizeRunId(raw) !== raw ? 'not-normalized' : 'validation-rejected';
  try { debug.log('mcp-server.aside', 'elanous-tool-call-run-id-dropped', { toolName, reason }); }
  catch { /* observation must not block the caller */ }
}

export async function handleMcpRequest(
  req: JsonRpcRequest,
  ctx: McpServerContext = {},
): Promise<JsonRpcResponse> {
  const id = req.id ?? null;
  const base = { jsonrpc: '2.0' as const, id };
  try {
    switch (req.method) {
      case 'initialize': {
        const clientInfo = req.params?.clientInfo as { name?: unknown } | undefined;
        if (typeof clientInfo?.name === 'string' && clientInfo.name.trim()) ctx.clientName = clientInfo.name.trim().slice(0, 80);
        return {
          ...base,
          result: {
            protocolVersion: negotiateMcpProtocolVersion(req.params?.protocolVersion),
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        };
      }

      case 'initialized':
      case 'notifications/initialized':
        return { ...base, result: {} };

      case 'tools/list': {
        await preloadCoreTools();
        await ensureDefaultMcpToolRuntimes();
        const surface = ctx.surface ?? 'mcp';
        const runtimes = listToolRuntimes(surface).filter(runtime =>
          browserAllowed(runtime, ctx) &&
          ((runtime.id !== 'msg_inbox' && runtime.id !== 'msg_ack') || Boolean(ctx.authenticatedSeat)),
        );

        const scoped = runtimes.filter(rt => !ctx.tokenScope || isToolAllowedForScope(rt.spec.name, ctx.tokenScope));
        const grouped = surface === 'mcp' && scoped.some(isBrowserMember);
        const visible = grouped ? scoped.filter(rt => !isBrowserMember(rt)) : scoped;
        const tools = visible.map(rt => runtimeToMcpTool(rt, surface));
        const group = ctx.browserMode === 'desktop' ? harnessBrowserGroup : browserGroup;
        const scopedTools = grouped ? [...tools, group] : tools;

        const triggerTools = ctx.mcpTrigger && resolveVerifiedMcpPat(ctx.mcpTrigger)
          ? mcpTriggerToolDescriptors()
          : [];
        const browserTools = grouped ? scopedTools.slice(tools.length) : tools.filter((_, i) => isBrowserMember(visible[i]!));
        logMcpToolsList(visible, surface, ctx.origin, grouped, browserTools);
        return { ...base, result: { tools: triggerTools.length ? [...scopedTools, ...triggerTools] : scopedTools } };
      }

      case 'tools/call': {
        await preloadCoreTools();
        await ensureDefaultMcpToolRuntimes();
        let name = typeof req.params?.name === 'string' ? req.params.name : '';
        if (isPaidStudioTool(name)) {
          return { ...base, error: { code: -32001, message: 'Run this command in chat and approve its cost there.' } };
        }
        if (isMcpTriggerToolName(name)) {
          const triggerArgs = (req.params?.arguments as Record<string, unknown>) ?? {};
          if (!ctx.mcpTrigger) {
            emitProxyCallIntent(name, ctx.origin, false, 'unauthorized');
            return {
              ...base,
              error: { code: -32001, message: 'unauthorized: MCP graph trigger requires PAT gateway authentication' },
            };
          }
          const triggerResult = await invokeInboundMcpGraphTrigger(name, triggerArgs, ctx.mcpTrigger);
          if (!triggerResult.ok && triggerResult.code === 'unauthorized') {
            emitProxyCallIntent(name, ctx.origin, false, 'unauthorized');
            return {
              ...base,
              error: { code: -32001, message: 'unauthorized: PAT gateway authentication required' },
            };
          }
          emitProxyCallIntent(name, ctx.origin, triggerResult.ok, triggerResult.ok ? undefined : triggerResult.reason);
          const output = triggerResult.ok
            ? `${name}: ${triggerResult.disposition} ${triggerResult.graphId} (${triggerResult.runId})`
            : `${name}: ${triggerResult.disposition} (${triggerResult.reason})`;
          return {
            ...base,
            result: {
              ...toMcpToolCallResult({ ...triggerResult, output }),
              ...(triggerResult.ok ? {} : { isError: true }),
            },
          };
        }
        if ((name === 'MsgInbox' || name === 'msg_inbox' || name === 'MsgAck' || name === 'msg_ack') && !ctx.authenticatedSeat) {
          return { ...base, error: { code: -32601, message: `unknown tool: ${name}` } };
        }
        if (ctx.tokenScope && !isToolAllowedForScope(name, ctx.tokenScope)) {
          emitProxyCallIntent(name, ctx.origin, false, 'unknown_tool');
          return { ...base, error: { code: -32601, message: `unknown tool: ${name}` } };
        }
        let args = (req.params?.arguments as Record<string, unknown>) ?? {};
        const surface = ctx.surface ?? 'mcp';
        if (surface === 'mcp' && name === browserGroup.name) {
          const members = listToolRuntimes(surface).filter(rt =>
            isBrowserMember(rt) && browserAllowed(rt, ctx) &&
            (!ctx.tokenScope || isToolAllowedForScope(rt.id, ctx.tokenScope)));
          if (!members.length) return { ...base, error: { code: -32601, message: 'unknown tool: browser' } };
          if (!Object.keys(args).length && !Array.isArray(args)) {
            return { ...base, result: toMcpToolCallResult({ tools: members.map(rt => runtimeToMcpTool(rt, surface)) }) };
          }
          if (typeof args.tool !== 'string' || !members.some(rt => rt.id === args.tool)
            || (args.args !== undefined && (!args.args || typeof args.args !== 'object' || Array.isArray(args.args)))) {
            return { ...base, error: { code: -32602, message: 'Call browser with {} to discover tools and their arguments.' } };
          }
          // Continue through the normal dispatch path, including run IDs, media and intent receipts.
          name = args.tool;
          args = (args.args ?? {}) as Record<string, unknown>;
        }
        const rt = getToolRuntime(name);
        const isAsideClient = isAsideMcpClient(ctx.clientName);
        const runId = isAsideClient ? mcpRunId(req.params) : undefined;
        if (isAsideClient && !runId) logAsideRunIdDrop(name, req.params);
        const asideReturn = runId !== undefined;
        const isExposedOnSurface = listToolRuntimes(surface).some(runtime => runtime.id === rt?.id);
        if (!rt || !isExposedOnSurface || !browserAllowed(rt, ctx)) {
          if (asideReturn) {
            try {
              debug.log('mcp-server.aside', 'elanous-tool-call', { runId, toolName: name });
              debug.log('mcp-server.aside', 'elanous-tool-result', {
                runId, toolName: name, ok: false,
                errorClass: rt ? 'tool_not_exposed' : 'unknown_tool',
              });
            } catch { /* observation must not block the caller */ }
          }
          emitProxyCallIntent(name, ctx.origin, false, 'unknown_tool');
          return {
            ...base,
            error: { code: -32601, message: `unknown tool: ${name}` },
          };
        }
        try {
          if (asideReturn) {
            try { debug.log('mcp-server.aside', 'elanous-tool-call', { runId, toolName: name }); }
            catch { /* observation must not block the caller */ }
          }
          const isMcpAgent = surface === 'mcp' && rt.id === 'agent';
          const agentArgs = isMcpAgent
            ? { ...args, run_in_background: args.run_in_background ?? true }
            : args;
          const agentConfig = isMcpAgent ? getUserConfig() : undefined;
          const agentCwd = typeof args.cwd === 'string' ? args.cwd : process.cwd();
          const agentTools = agentConfig
            ? buildCliAgentTools(agentConfig, undefined, agentCwd)
            : undefined;
          let browserOut: ToolRunResult | null = null;
          if (surface === 'mcp' && desktopBrowserNames.has(name) && ctx.browserMode !== 'desktop') {
            if (rt.spec.name !== rt.id || rt.spec.parameters?.type !== 'object' || !rt.spec.parameters.properties) {
              throw new Error(`Invalid browser verb schema for ${name}`);
            }
            const { fleetHosts, parseBrowserFleetPolicy } = await import('../nexus/worker-registry/browser-fleet.js');
            const selector = parseBrowserFleetPolicy().hostSelector;
            const browserDeps = ctx.browser ?? {};
            const selectedHost = fleetHosts(selector, browserDeps.facts?.())[0];
            if (selectedHost !== undefined) {
              const { executeBrowserDoor } = await import('../cli/browser-door.js');
              browserOut = await executeBrowserDoor(name.slice('desktop_browser_'.length), {
                args: JSON.stringify(agentArgs),
                wait: false,
                host: selectedHost,
                ...(runId ? { runId } : {}),
              }, browserDeps) as ToolRunResult;
            } else if (browserDeps.facts) {
              browserOut = { ok: false, code: 'ineligible-host', output: 'No eligible browser host is available in the world ledger.' };
            }
          }
          const out = browserOut ?? await dispatchToolByName(name, agentArgs, {
            surface,
            ...(ctx.clientName ? { mcpClient: ctx.clientName } : {}),
            ...(ctx.authenticatedSeat ? { authenticatedSeat: ctx.authenticatedSeat } : {}),
            ...(runId ? { runId } : {}),
            ...(agentTools ? {
              agentHostTools: agentTools.specs,
              agentCwd,
              agentDispatchTool: agentTools.dispatch,
              buildChildToolCatalog: (childCwd: string) => buildCliAgentTools(agentConfig, undefined, childCwd),
            } : {}),
          });
          recordBrowserHandReceipt(name, args, ctx, 'ok' in out ? out.ok === true : null);
          if (isMcpAgent && 'taskId' in out && typeof out.taskId === 'string') {
            debug.log('mcp.agent', 'spawned', {
              taskId: out.taskId,
              client: ctx.clientName,
              background: agentArgs.run_in_background === true,
            });
          }
          if (asideReturn) {
            const resultRecord = out && typeof out === 'object' ? out as Record<string, unknown> : {};
            const toolOk = resultRecord.ok === false || resultRecord.isError === true
              ? false
              : resultRecord.ok === true ? true : null;
            try { debug.log('mcp-server.aside', 'elanous-tool-result', { runId, toolName: name, ok: toolOk }); }
            catch { /* observation must not block the caller */ }
          }
          emitProxyCallIntent(name, ctx.origin, true);
          return { ...base, result: toMcpToolCallResult(out) };
        } catch (err) {
          recordBrowserHandReceipt(name, args, ctx, false);
          const msg = err instanceof Error ? err.message : String(err);
          if (asideReturn) {
            try { debug.log('mcp-server.aside', 'elanous-tool-result', { runId, toolName: name, ok: false, errorClass: err instanceof Error ? err.name : 'unknown' }); }
            catch { /* observation must not block the caller */ }
          }
          emitProxyCallIntent(name, ctx.origin, false, msg);
          throw err;
        }
      }

      case 'ping':
        return { ...base, result: {} };

      default:
        return {
          ...base,
          error: { code: -32601, message: `method not found: ${req.method}` },
        };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ...base, error: { code: -32000, message: msg } };
  }
}

let preloaded: Promise<unknown> | null = null;

async function preloadCoreTools(): Promise<void> {
  preloaded ??= import('../domains/core-tools.js').catch(() => {});
  await preloaded;
}

/** Ensure direct MCP transports expose elanous-owned runtimes even before
 * the daemon's broader boot sequence has registered them. Registration is
 * idempotent, so externally registered proxy runtimes remain untouched. */
async function ensureDefaultMcpToolRuntimes(): Promise<void> {
  if (!getToolRuntime('elanous_fs_list')) {
    const { registerAllDefaultToolRuntimes } = await import('../tool-runtime/index.js');
    registerAllDefaultToolRuntimes();
  }
}

/** Client identity is self-reported, not authorization. Record handles only, never page content. */
function recordBrowserHandReceipt(name: string, args: Record<string, unknown>, ctx: McpServerContext, ok: boolean | null): void {
  if ((ctx.surface ?? 'mcp') !== 'mcp' || !desktopBrowserNames.has(name)) return;
  const run = browserRunContext(args);
  if (!run) return;
  try {
    debug.log('mcp.browser', 'hand-receipt', {
      ...run, client: ctx.clientName ?? null, tool: name, ok,
    });
  } catch { /* Observation must not change the browser result. */ }
}

function browserAllowed(rt: ToolRuntime, ctx: McpServerContext): boolean {
  return ctx.browserMode !== 'desktop' || !isBrowserMember(rt) || desktopBrowserNames.has(rt.id);
}

function isBrowserMember(rt: ToolRuntime): boolean {
  return browserNames.has(rt.id) && rt.spec.name === rt.id;
}

const builtinCliToolIds = new Set(BUILTIN_CLI_TOOLS.map(tool => tool.id));

function logMcpToolsList(
  tools: ToolRuntime[],
  surface: ToolSurface,
  origin: McpServerContext['origin'],
  grouped: boolean,
  browserTools: readonly { name: string }[],
): void {
  try {
    let nativeToolCount = Number(grouped);
    for (const tool of tools) {
      if (findNativeTool(tool.id) || builtinCliToolIds.has(tool.id)) nativeToolCount += 1;
    }
    debug.log('mcp.tools-list', 'responded', {
      surface,
      origin: origin ?? null,
      totalToolCount: tools.length + Number(grouped),
      browserStartupTokenEstimate: browserTools.length ? estimateTokens(JSON.stringify(browserTools)) : 0,
      nativeToolCount,
      proxyToolCount: tools.length + Number(grouped) - nativeToolCount,
    });
  } catch { /* observability must not break JSON-RPC */ }
}

function runtimeToMcpTool(rt: ToolRuntime, surface: ToolSurface) {
  const inputSchema = surface === 'mcp' && rt.id === 'msg_ack'
    ? { type: 'object', properties: {
        ids: { type: 'array', items: { type: 'integer' }, description: 'Acknowledge exactly these message IDs for the authenticated seat (per id).' },
        id: { type: 'integer', description: 'Acknowledge every message through this ID for the authenticated seat.' },
        receipted: { type: 'boolean', description: 'true = also acknowledge every message that already has a terminal receipt.' },
      }, additionalProperties: false }
    : rt.id === 'msg_inbox'
      ? rt.spec.parameters
      : surface === 'mcp' && rt.id === 'agent'
    ? {
        ...rt.spec.parameters,
        properties: {
          ...(rt.spec.parameters.properties as Record<string, unknown>),
          cwd: {
            type: 'string',
            description: 'Optional MCP working directory for the child. Defaults to the MCP server process cwd.',
          },
        },
      }
    : rt.spec.parameters;
  // Over MCP the agent tool runs in the background unless the caller says otherwise (client tool
  // timeouts are short) — say so in the description the MCP client shows its model (#21088 review).
  const description = surface === 'mcp' && rt.id === 'agent'
    ? `${rt.spec.description} Over MCP this returns immediately with a taskId (run_in_background defaults to true); collect the result with AgentOutput(taskId, block: true) and cancel with AgentStop(taskId). Pass cwd to run the child in a specific project folder.`
    : rt.spec.description;
  return {
    name: rt.spec.name,
    description,
    inputSchema,
  };
}

function toMcpToolCallResult(out: ToolRunResult): Record<string, unknown> {
  // Image-bearing results (ToolRunResult convention: top-level `mediaType: image/*` + `dataB64`) go out as an MCP
  // image block so a vision model sees the picture (DESKTOP-BROWSER-AGENT-TOOLS screenshot); the bytes are not repeated
  // in the text or structuredContent.
  const record = out as Record<string, unknown>;
  if (typeof record.mediaType === 'string' && record.mediaType.startsWith('image/') && typeof record.dataB64 === 'string') {
    const { dataB64, ...rest } = record;
    const text = typeof rest.output === 'string' ? rest.output : JSON.stringify(rest);
    return {
      content: [{ type: 'image', data: dataB64, mimeType: record.mediaType }, { type: 'text', text }],
      structuredContent: rest,
    };
  }
  // MCP tool-call result convention: { content: [ { type:'text', text } ] }.
  // For tools whose result has a summary `output` we surface that as
  // the text; the full structured payload lives in `structuredContent`
  // for clients that care.
  const outputText =
    typeof (out as { output?: unknown }).output === 'string'
      ? String((out as { output?: unknown }).output)
      : JSON.stringify(out);
  return {
    content: [{ type: 'text', text: outputText }],
    structuredContent: out as unknown,
  };
}

// ─── Stdio wiring ────────────────────────────────────────────────

export interface McpStdioStream {
  onLine(cb: (line: string) => void): () => void;
  write(line: string): void;
}

export function createMcpStdioServer(
  stream: McpStdioStream,
  ctx: McpServerContext = {},
): { stop: () => void } {
  const dispose = stream.onLine(async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      stream.write(JSON.stringify({
        jsonrpc: '2.0', id: null,
        error: { code: -32700, message: 'parse error' },
      }));
      return;
    }
    const resp = await handleMcpRequest(req, ctx);
    // Notifications (no `id`) are fire-and-forget per JSON-RPC 2.0.
    if (req.id === undefined || req.id === null) return;
    stream.write(JSON.stringify(resp));
  });
  return { stop: () => dispose() };
}

/** Convenience — pipe to process.stdin/stdout. The returned stop()
 *  removes listeners but does NOT close stdin (the caller may still
 *  want other consumers). */
export function startMcpStdioServer(ctx: McpServerContext = {}): { stop: () => void } {
  const listeners = new Set<(line: string) => void>();
  let buffer = '';
  const onData = (chunk: Buffer | string) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      for (const cb of listeners) { try { cb(line); } catch { /* swallow */ } }
    }
  };
  process.stdin.on('data', onData);
  const stream: McpStdioStream = {
    onLine(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    write(line) { process.stdout.write(line + '\n'); },
  };
  const inner = createMcpStdioServer(stream, ctx);
  return {
    stop: () => {
      process.stdin.off('data', onData);
      inner.stop();
    },
  };
}
