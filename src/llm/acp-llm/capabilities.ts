import { ACP_LLM_BACKENDS, type AcpLlmBackendId, type AcpLlmBackendProfile } from './backends.js';
import type { McpTransport } from './mcp-bridge.js';
import type { AcpLlmPool, PoolAgent } from './pool.js';
import { acpLlmPoolFor } from './pool-registry.js';
import type { PeerPromptCaps } from './prompt.js';

export function peerCaps(agent: PoolAgent): PeerPromptCaps {
  const p = agent.getCapabilities()?.prompt;
  return { image: p?.image === true, audio: p?.audio === true, embeddedContext: p?.embeddedContext === true };
}

/** Transport for our MCP server on this peer: the backend's preference filtered by what the peer takes; null = emulate. */
export function pickMcpTransport(profile: AcpLlmBackendProfile, agent: PoolAgent): McpTransport | null {
  const mcp = agent.getCapabilities()?.mcp;
  for (const t of profile.mcp.transports) {
    if (t === 'http' && (mcp?.http === true || profile.mcp.httpUnadvertised)) return 'http';
    // stdio: the relay is a TypeScript file this runtime (bun) runs directly.
    if (t === 'stdio' && typeof process.versions.bun === 'string') return 'stdio';
  }
  return null;
}

function initMeta(pool: AcpLlmPool): Record<string, unknown> {
  const m = pool.initialize?._meta;
  return m && typeof m === 'object' ? m as Record<string, unknown> : {};
}

export function steeringSupported(pool: AcpLlmPool): boolean {
  const s = initMeta(pool).steering;
  return !!s && typeof s === 'object' && (s as Record<string, unknown>).supported === true;
}

export function goalMethod(pool: AcpLlmPool): string | null {
  const g = initMeta(pool).goal;
  const m = g && typeof g === 'object' ? (g as Record<string, unknown>).controlMethod : undefined;
  return typeof m === 'string' ? m : null;
}

/** What this route can do — read from the backend's own `initialize` answer when a worker has started (null fields = not known yet). */
export interface AcpLlmCapabilities {
  route: string;
  billing: 'subscription';
  protocolVersion: number | null;
  streaming: true;
  /** Native = our tools served over MCP on this transport (null = not known yet / not possible); emulation is the fallback. */
  tools: { native: McpTransport | null; fallback: 'emulated-json' };
  structuredOutput: 'emulated-json';
  systemPrompt: 'replace' | 'append';
  vendorToolsOff: 'native' | 'deny';
  warmPool: { maxWorkers: number; memoryCapMb: number };
  images: boolean | null;
  audio: boolean | null;
  embeddedContext: boolean | null;
  session: { load: boolean | null; resume: boolean | null; fork: boolean | null; close: boolean | null };
  /** How the next turn of a conversation is had, best first (the open session itself is always tried first). */
  continuation: Array<'same-session' | 'resume' | 'load' | 'fork' | 'transcript'>;
  /** Urgent input injected into a running answer (`_session/steering`) · goal set/clear (`_session/goal`). Entry point: `acpLlmSteer`. */
  steering: boolean | null;
  goal: boolean | null;
  mcp: { http: boolean | null; sse: boolean | null };
  authMethods: string[] | null;
  /** Vendor extensions advertised in initialize `_meta` (e.g. claude: steering, promptQueueing, goal). */
  extensions: string[];
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
}

export function acpLlmCapabilities(backend: AcpLlmBackendId, pool: AcpLlmPool = acpLlmPoolFor(backend)): AcpLlmCapabilities {
  const profile = ACP_LLM_BACKENDS[backend];
  const init = pool.initialize;
  const caps = rec(init?.agentCapabilities);
  const prompt = rec(caps?.promptCapabilities);
  const sess = rec(caps?.sessionCapabilities);
  const mcp = rec(caps?.mcpCapabilities);
  const known = init !== null;
  const has = (o: Record<string, unknown> | undefined, k: string): boolean | null => (known ? o?.[k] != null && o?.[k] !== false : null);
  const extensions = [
    ...Object.keys(rec(init?._meta) ?? {}),
    ...Object.keys(rec(caps?._meta) ?? {}).flatMap((k) => (k === 'claudeCode' ? Object.keys(rec(rec(caps?._meta)?.claudeCode) ?? {}) : [k])),
  ].sort();
  return {
    route: `acp:${backend}`,
    billing: 'subscription',
    protocolVersion: typeof init?.protocolVersion === 'number' ? init.protocolVersion : null,
    streaming: true,
    tools: { native: known ? (profile.mcp.transports.find((t) => (t === 'http' ? mcp?.http === true : typeof process.versions.bun === 'string')) ?? null) : null, fallback: 'emulated-json' },
    structuredOutput: 'emulated-json',
    systemPrompt: profile.systemPrompt.mode,
    vendorToolsOff: profile.toolsOff,
    warmPool: { maxWorkers: pool.policy.maxWorkers, memoryCapMb: pool.policy.memoryCapMb },
    images: known ? prompt?.image === true : null,
    audio: known ? prompt?.audio === true : null,
    embeddedContext: known ? prompt?.embeddedContext === true : null,
    session: { load: known ? caps?.loadSession === true : null, resume: has(sess, 'resume'), fork: has(sess, 'fork'), close: has(sess, 'close') },
    continuation: [
      'same-session',
      ...(has(sess, 'resume') ? ['resume' as const] : []),
      ...(known && caps?.loadSession === true ? ['load' as const] : []),
      ...(has(sess, 'fork') ? ['fork' as const] : []),
      'transcript',
    ],
    steering: known ? steeringSupported(pool) : null,
    goal: known ? goalMethod(pool) !== null : null,
    mcp: { http: known ? mcp?.http === true : null, sse: known ? mcp?.sse === true : null },
    authMethods: known && Array.isArray(init?.authMethods) ? (init.authMethods as Array<{ id?: unknown }>).map((m) => String(m.id)) : null,
    extensions,
  };
}
