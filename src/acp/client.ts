// ACP client — spawns an ACP-speaking subprocess (claude-agent-acp,
// grok, etc.) and exposes a small surface for prompts +
// streaming session updates.
//
// Architecture (matches zed/crates/agent_servers/src/acp.rs:193-280):
//   1. spawn the backend binary with stdio piped
//   2. wrap stdin/stdout in an ndJsonStream from @agentclientprotocol/sdk
//   3. open an AcpLink (acp-client-link.ts) — one initialize negotiates the
//      version, then the SDK 2.x ClientApp of that version (v2 native · v1
//      fallback) handles JSON-RPC framing, routing and validation
//   4. the link calls back here with v1-shaped session updates, which are
//      routed by sessionId to the in-flight prompt's callback
//
// One AcpAgent owns ONE subprocess but can host MANY sessions. The
// session-store layer maps chatId → sessionId so a Telegram or
// Discord chat keeps its conversation across messages.

import { agyBinPolicy, probeAgyBin } from './agy-bin-policy.js';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { getSessionCwd } from '../session/working-dir.js';
import { NESTED_AGENT_ENV_BLOCKLIST } from '../agent/nested-agent-env.js';
import { agyBackend, claudeBackend, grokBackend } from '../agent-mission/backends.js';
import { observeAcpTurn } from './turn-observation.js';
import { debug, redactSecretText } from '../debug/log.js';
import {
  ndJsonStream,
  RequestError,
  type ContentBlock,
  type PermissionOption,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionUpdate,
  type SessionId,
  type SessionConfigOption,
  type StopReason,
} from '@agentclientprotocol/sdk';
import { getAcpBackend, type AcpBackendSpec } from './backend-registry.js';
import { grokApiKeyEnvName } from './grok-auth-probe.js';
import { grokAuthHint, isGrokAuthError } from './grok-auth.js';
import { providerEnvKey } from '../llm/provider-credentials.js';
import { getUserConfig } from '../user-config/reader.js';
import { createAcpStderrSummarizer } from './stderr-summary.js';
import { type AcpAuthState } from './acp-v2-shapes.js';
import { openAcpLink, type AcpLink, type AcpLinkHost, type ForkSessionResponse } from './acp-client-link.js';
import type { AcpTurnState } from './acp-v1-v2-shim.js';
import {
  AcpForkSessionUnsupportedError,
  AcpListSessionsUnsupportedError,
  AcpLoadSessionUnsupportedError,
  AcpResumeSessionUnsupportedError,
  buildClientDeclaration,
  parsePeerCapabilities,
  type ElanousCapabilities,
} from './capabilities.js';
import type {
  ListSessionsResponse,
  LoadSessionResponse,
  McpServer,
  ResumeSessionResponse,
} from '@agentclientprotocol/sdk';

// Keep the legacy wire shape for consumers and peers that still advertise session models.
interface ModelInfo { modelId: string; name: string }
interface SessionModelState { currentModelId: string; availableModels: ModelInfo[] }

function claudeModelState(options: SessionConfigOption[] | null | undefined): SessionModelState | undefined {
  // claude-agent-acp 0.81.2 publishes its model selector as a config option.
  const model = options?.find(option => option.id === 'model' && option.type === 'select');
  if (!model || model.type !== 'select') return undefined;
  return {
    currentModelId: model.currentValue,
    availableModels: model.options.flatMap(option => 'options' in option ? option.options : [option])
      .map(option => ({ modelId: option.value, name: option.name })),
  };
}

export class AcpAuthRequiredError extends Error {
  readonly backendId: string;
  constructor(backendId: string) {
    super('Claude Code 구독 로그인이 필요합니다 — 터미널에서 `claude /login`');
    this.name = 'AcpAuthRequiredError';
    this.backendId = backendId;
  }
}

export const ACP_UNKNOWN_EXTERNAL_PERFORMER = 'acp-external:unknown';

export function resolveAcpClientTurnPerformer(backendId: string | null | undefined): string {
  return backendId && backendId.trim().length > 0 ? backendId : ACP_UNKNOWN_EXTERNAL_PERFORMER;
}

/** MT3 — Prepare env for a nested elanous (or agent) subprocess. The
 *  child must not inherit the parent's XDG_CONFIG_HOME so its hints/
 *  plugins/allowlist live in a separate directory. Generates a fresh
 *  ELANOUS_SESSION_ID if the caller didn't pin one. The returned object
 *  can be merged over process.env; the blocklist above handles
 *  stripping the parent-only identity vars. */
export function prepareNestedChildEnv(
  overrides: Record<string, string> = {},
): Record<string, string> {
  const xdgRoot = overrides['XDG_CONFIG_HOME'] ?? `/tmp/elanous-nested-${process.pid}-${Date.now()}`;
  const sessionId = overrides['ELANOUS_SESSION_ID']
    ?? `nested-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    ...overrides,
    XDG_CONFIG_HOME: xdgRoot,
    ELANOUS_SESSION_ID: sessionId,
  };
}

/** Per-prompt streaming callback. Called for every SessionUpdate the
 *  agent emits during the turn (text chunks, tool calls, plan
 *  updates, ...). Synchronous so the agent's stream isn't held up
 *  by slow consumers — enqueue + drain in your own code if needed. */
export type AcpUpdateCallback = (update: SessionUpdate) => void;

export const ACP_FRAME_LOG_BODY_LIMIT_BYTES = 8 * 1024;

export type AcpFrameDirection = 'outgoing' | 'incoming';

/** Raw-frame tap (HAND-ADAPTER-ACP): every complete NDJSON frame on the
 *  shared connection, parsed (`undefined` when the line is not JSON). Read-only
 *  — the bytes still reach the SDK unchanged; a tap error never breaks transport. */
export type AcpFrameTap = (direction: AcpFrameDirection, frame: unknown) => void;

function truncateAcpFrameBody(body: string): { body: string; bodyTruncated: boolean } {
  const bytes = Buffer.from(body, 'utf8');
  if (bytes.byteLength <= ACP_FRAME_LOG_BODY_LIMIT_BYTES) return { body, bodyTruncated: false };

  let end = ACP_FRAME_LOG_BODY_LIMIT_BYTES;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return {
    body: bytes.subarray(0, end).toString('utf8'),
    bodyTruncated: true,
  };
}

function tapFrame(tap: AcpFrameTap | undefined, direction: AcpFrameDirection, parsed: unknown): void {
  if (!tap) return;
  try { tap(direction, parsed); } catch { /* a tap never interrupts ACP transport */ }
}

function observeAcpFrame(direction: AcpFrameDirection, frame: Uint8Array, tap?: AcpFrameTap): void {
  let decoded: unknown;
  try {
    const rawBody = new TextDecoder().decode(frame);
    const parsed = JSON.parse(rawBody) as { id?: unknown; method?: unknown };
    decoded = parsed;
    tapFrame(tap, direction, parsed);
    const method = typeof parsed.method === 'string' ? parsed.method : null;
    // Authentication notifications may contain an email: never log their raw frame.
    if (direction === 'incoming' && method === '_auth/status_update') return;
    const truncated = truncateAcpFrameBody(redactSecretText(rawBody));
    debug.log('acp.client', 'frame', {
      direction,
      id: parsed.id ?? null,
      method,
      hasMethod: method !== null,
      bytes: frame.byteLength,
      ...truncated,
      parseFailed: false,
    });
  } catch {
    if (decoded === undefined && frame.byteLength > 0) tapFrame(tap, direction, undefined);
    try {
      const truncated = truncateAcpFrameBody(redactSecretText(new TextDecoder().decode(frame)));
      debug.log('acp.client', 'frame', {
        direction,
        id: null,
        method: null,
        hasMethod: false,
        bytes: frame.byteLength,
        ...truncated,
        parseFailed: true,
      });
    } catch {
      // Observation must never interrupt ACP transport.
    }
  }
}

function createAcpFrameObserver(direction: AcpFrameDirection, tap?: AcpFrameTap): (chunk: Uint8Array) => void {
  let pending = new Uint8Array(0);
  return (chunk: Uint8Array): void => {
    try {
      const combined = new Uint8Array(pending.byteLength + chunk.byteLength);
      combined.set(pending);
      combined.set(chunk, pending.byteLength);
      let frameStart = 0;
      for (let index = 0; index < combined.byteLength; index += 1) {
        if (combined[index] === 0x0a) {
          const frameEnd = index > frameStart && combined[index - 1] === 0x0d ? index - 1 : index;
          observeAcpFrame(direction, combined.subarray(frameStart, frameEnd), tap);
          frameStart = index + 1;
        }
      }
      pending = combined.slice(frameStart);
    } catch {
      // Observation must never interrupt ACP transport.
    }
  };
}

/** Wrap the streams owned by AcpAgent, observing complete NDJSON frames without
 * changing the bytes or ordering supplied to the ACP SDK. */
export function createObservedAcpStreams(
  writable: WritableStream<Uint8Array>,
  readable: ReadableStream<Uint8Array>,
  tap?: AcpFrameTap,
): { writable: WritableStream<Uint8Array>; readable: ReadableStream<Uint8Array> } {
  const observeOutgoing = createAcpFrameObserver('outgoing', tap);
  const observeIncoming = createAcpFrameObserver('incoming', tap);
  const writer = writable.getWriter();
  return {
    writable: new WritableStream<Uint8Array>({
      async write(chunk): Promise<void> {
        observeOutgoing(chunk);
        await writer.write(chunk);
      },
      async close(): Promise<void> {
        await writer.close();
      },
      async abort(reason): Promise<void> {
        await writer.abort(reason);
      },
    }),
    readable: readable.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller): void {
        observeIncoming(chunk);
        controller.enqueue(chunk);
      },
    })),
  };
}

/** Resolved prompt result. `stopReason` mirrors the ACP enum
 *  ('end_turn' | 'cancelled' | 'max_tokens' | ...). */
export interface AcpPromptResult {
  stopReason: StopReason;
  /** ACP PromptResponse.usage (token counts) when the peer sends it — e.g. agy acp. */
  usage?: unknown;
}

export interface AcpPermissionApprovalRequest {
  backendId: string;
  sessionId: string;
  title: string;
  kind?: string;
  rawInput?: unknown;
  options: PermissionOption[];
  /** ACP-LLM-PR2 — the tool call's own `_meta` (claude: `claudeCode.toolName` · `mcpServer`), so a host can tell its own MCP tools apart. */
  toolCallMeta?: Record<string, unknown>;
}

export type AcpPermissionApprover = (req: AcpPermissionApprovalRequest) => Promise<boolean>;

/** AU5 — ACP question bridge. Shape of a structured question the
 *  ACP subprocess wants to surface. Mirrors elanous's AskUserQuestion
 *  request (1-3 questions × 2-4 options) so the hosting dashboard
 *  can route directly into the same modal.
 *
 *  Subprocesses that don't emit this shape continue to use the
 *  permission path unchanged — no compatibility break. When they
 *  DO emit it (via either a custom session update or the
 *  request_permission piggyback we detect below), the dashboard
 *  can route through AskUserQuestionResolver (AU4). */
export interface AcpQuestionRequest {
  backendId: string;
  sessionId: string;
  /** 1-3 questions, each with id + header + options. */
  questions: Array<{
    id: string;
    header: string;
    question: string;
    options: Array<{ label: string; description: string; preview?: string }>;
    multiSelect?: boolean;
    includeOther?: boolean;
  }>;
}

export interface AcpQuestionResponse {
  /** id → selected label (single) or array of labels (multiSelect). */
  answers: Record<string, string | string[]>;
  /** Optional free-form responses when the user picked "Other". */
  otherText?: Record<string, string>;
  /** User dismissed without answering — subprocess should treat
   *  this the same as a permission 'cancelled'. */
  cancelled?: boolean;
}

export type AcpQuestionApprover = (req: AcpQuestionRequest) => Promise<AcpQuestionResponse>;

interface PendingSession {
  onUpdate: AcpUpdateCallback;
  agentChars: number;
}

interface AcpAuthEnvObservation {
  authEnvPresent: boolean;
  authEnvName: string | null;
}

interface AcpBillingEnvScrubObservation {
  billingEnvScrubEnabled: boolean;
  scrubbedBillingEnv: string[];
  forcedBillingEnv: string[];
}

function acpBillingEnvByBackend(): Readonly<Record<string, readonly string[]>> {
  return {
    claude: claudeBackend.scrubEnv ?? [],
    // agy acp hand (acp-hand-runner) — same executable as the agy PTY backend.
    agy: agyBackend.scrubEnv ?? [],
    grok: grokBackend.scrubEnv ?? [],
  };
}

const ACP_FORCED_BILLING_ENV_BY_BACKEND: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  grok: { GROK_DISABLE_API_KEY_AUTH: '1' },
};

function scrubAcpBillingEnv(spec: AcpBackendSpec, env: NodeJS.ProcessEnv): AcpBillingEnvScrubObservation {
  // CONFIG-ALWAYS-TRUE-OUT 11-05 — the acp.scrubBillingEnv opt-out was removed (never set false):
  // billing credentials are always scrubbed. `billingEnvScrubEnabled` stays in the observation
  // so existing log readers keep their field.
  const scrubbedBillingEnv: string[] = [];
  const forcedBillingEnv: string[] = [];
  for (const key of acpBillingEnvByBackend()[spec.id] ?? []) {
    if (key in env) {
      delete env[key];
      scrubbedBillingEnv.push(key);
    }
  }
  for (const [key, value] of Object.entries(ACP_FORCED_BILLING_ENV_BY_BACKEND[spec.id] ?? {})) {
    if (!(key in env)) {
      env[key] = value;
      forcedBillingEnv.push(key);
    }
  }
  return { billingEnvScrubEnabled: true, scrubbedBillingEnv, forcedBillingEnv };
}

function observeAcpAuthEnv(spec: AcpBackendSpec, env: NodeJS.ProcessEnv): AcpAuthEnvObservation {
  const authEnvName = spec.id === 'grok'
    ? grokApiKeyEnvName(env)
    : providerEnvKey(spec.id === 'claude' ? 'anthropic' : spec.id) ?? spec.requiresEnv ?? null;
  return {
    authEnvPresent: authEnvName !== null && Boolean(env[authEnvName]),
    authEnvName: authEnvName !== null && env[authEnvName] ? authEnvName : null,
  };
}

function agentUpdateChars(update: SessionUpdate): number {
  return update.sessionUpdate === 'agent_message_chunk'
    && update.content.type === 'text'
    ? update.content.text.length
    : 0;
}

export interface AcpClientInfo {
  name: string;
  version: string;
}

export type AcpPackageMetadataReader = () => unknown;

const DEFAULT_CLIENT_INFO: AcpClientInfo = { name: 'elanous', version: '0.0.0' };

function readOwnPackageMetadata(): unknown {
  return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
}

export function readClientInfo(
  readPackageMetadata: AcpPackageMetadataReader = readOwnPackageMetadata,
): AcpClientInfo {
  try {
    const metadata = readPackageMetadata();
    if (typeof metadata !== 'object' || metadata === null) return DEFAULT_CLIENT_INFO;
    const { name, version } = metadata as { name?: unknown; version?: unknown };
    return {
      name: typeof name === 'string' && name.length > 0 ? name : DEFAULT_CLIENT_INFO.name,
      version: typeof version === 'string' && version.length > 0 ? version : DEFAULT_CLIENT_INFO.version,
    };
  } catch {
    return DEFAULT_CLIENT_INFO;
  }
}

export interface AcpAgentOpts {
  /** Backend id from ACP_BACKENDS. */
  backendId: string;
  /** Review-owned ACP executable override; never changes the shared backend registry. */
  backendSpec?: AcpBackendSpec;
  /** Resolve Claude review executables afresh for each review. */
  claudeReviewLaunch?: boolean;
  /** Override the installed package root for isolated resolver fixtures. */
  packageRoot?: string;
  /** Working directory the agent runs in (cwd argument to spawn).
   *  Affects file-tool resolution. Default: getSessionCwd() so a
   *  Ctrl+W / /wd in the dashboard retargets new ACP agents. */
  cwd?: string;
  /** Extra env vars to pass to the subprocess. Inherits from
   *  process.env unless overridden. */
  env?: Record<string, string>;
  /** Test seam: replace the child process without launching Claude. */
  spawnChild?: typeof spawn;
  /** Session-scoped Codex app-server configuration arguments. Ignored by
   *  non-Codex ACP backends. */
  codexArgs?: readonly string[];
  /** Logger — wired from elanous's debug.log when running inside the
   *  bot, or console.error when running standalone. Receives both
   *  ACP-level events and stderr lines from the subprocess. */
  log?: (msg: string) => void;
  /** Called after a successful initialize negotiation with the normalized
   *  peer capability snapshot. Observers must not affect ACP operation. */
  onCapabilities?: (capabilities: ElanousCapabilities) => void;
  /** Optional UI bridge for ACP session/request_permission. When
   *  omitted, sensitive tool calls are cancelled by default. */
  permissionApprover?: AcpPermissionApprover;
  /** AU5 — optional UI bridge for structured user questions emitted
   *  by the subprocess. When omitted, questions detected inside a
   *  request_permission call fall back to the permission approver
   *  (i.e. degrade gracefully as yes/no). */
  questionApprover?: AcpQuestionApprover;
  /** Protocol versions this caller can speak (HAND-ADAPTER-ACP). The highest
   *  is offered at initialize; the peer's answer must be one of them. Omitted
   *  = the backend spec's `protocolVersions`, else the SDK version only, with
   *  the strict mismatch check. */
  protocolVersions?: readonly number[];
  /** Read-only raw-frame tap (see AcpFrameTap). */
  onFrame?: AcpFrameTap;
  /** ACP-V1-PEER-V2-SHIM — turn state per session (running · requires_action · idle with stop reason
   *  and usage), the same on a v2 peer and on a v1 peer seen through the shim. Observers only. */
  onTurnState?: (sessionId: SessionId, state: AcpTurnState) => void;
}

/** ACP-V2-NATIVE — a backend shipped as a JS package bin (claude-agent-acp) runs on the runtime
 *  elanous itself runs on (bun or node), not on whatever `node` the shebang finds. The adapter's
 *  `engines.node >=22` then never depends on the machine's Node (12-03: a VM with Node 18 crashed
 *  the bundled adapter at start). Anything else — a native binary, a configured path — spawns as is. */
export function hostRuntimeLaunch(
  spec: Pick<AcpBackendSpec, 'runOnHostRuntime' | 'args'>,
  binPath: string,
  runtime: string = process.execPath,
): { command: string; args: string[] } {
  if (!spec.runOnHostRuntime || !binPath.includes(`node_modules`)) return { command: binPath, args: [...spec.args] };
  let entry: string;
  if (binPath.endsWith('.cmd')) {
    try {
      const shim = readFileSync(binPath, 'ascii');
      const target = /"%~dp0\.\.\\([^"\r\n]+)" %\*/i.exec(shim)?.[1];
      if (target && !/(^|\\)\.\.(\\|$)/.test(target)) {
        const script = resolve(dirname(binPath), '..', ...target.split('\\'));
        if (/\.(c|m)?js$/.test(script)) return { command: runtime, args: [script, ...spec.args] };
      }
    } catch { /* Fall back to the original command. */ }
  }
  try { entry = realpathSync(binPath); } catch { return { command: binPath, args: [...spec.args] }; }
  return /\.(c|m)?js$/.test(entry) ? { command: runtime, args: [entry, ...spec.args] } : { command: binPath, args: [...spec.args] };
}

function isUnsupportedSteerMethodError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return /method[ _-]?not[ _-]?found|unknown method|-32601/i.test(String(error));
  }
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    data?: { details?: unknown };
  };
  if (candidate.code === -32601) return true;
  const details = candidate.data?.details;
  const diagnostic = [candidate.message, details]
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
  return /method[ _-]?not[ _-]?found|unknown method|-32601/i.test(diagnostic);
}

/** A JSON-RPC error answer from the peer (it got the call and said no) — not a local failure such as a missing method. */
function isPeerRefusal(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'number' && Number.isInteger(code) && code < 0;
}

/** RELAY-READS-ONCE (12-25, HQ): each of 40 workers ran the vendor's status command every 15 minutes. It took 21 s in the middle under
 *  load, over the 15 s we wait, so the answer was «unknown» and the command ignored SIGTERM and stayed. Signed in or not is one fact
 *  per login: one run at a time, its answer used by every worker until the recheck time. A failed prompt asks anew. */
const authReads = new Map<string, { at: number; running: boolean; state: Promise<AcpAuthState> }>();
export function sharedAuth(key: string, ms: number, probe: () => Promise<AcpAuthState>, now: () => number = Date.now): Promise<AcpAuthState> {
  const last = authReads.get(key);
  if (last && (last.running || now() - last.at < ms)) return last.state;
  const mine = { at: now(), running: true, state: probe() };
  authReads.set(key, mine);
  void mine.state.then(state => { mine.running = false; if (state === 'unknown') mine.at = -Infinity; }, () => { mine.running = false; mine.at = -Infinity; });
  return mine.state;
}

export class AcpAgent {
  private readonly spec: AcpBackendSpec;
  private readonly cwd: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly spawnChild: typeof spawn;
  private readonly hasCustomSpawnChild: boolean;
  private readonly billingEnvScrub: AcpBillingEnvScrubObservation;
  private readonly claudeReviewLaunch: boolean;
  private readonly packageRoot: string | undefined;
  private readonly log: (msg: string) => void;
  private readonly onCapabilities: ((capabilities: ElanousCapabilities) => void) | undefined;
  private proc: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  /** ACP-SDK-2X — the live connection (SDK 2.x ClientApp of the negotiated version). */
  private connection: AcpLink | null = null;
  private readonly pendingBySession = new Map<SessionId, PendingSession>();
  /** Per-session model catalog captured from `session/new` (Claude configOptions
   *  or the legacy model extension). Lets callers pick a model tier via
   *  `selectSessionModel`. Empty when the backend doesn't advertise models. */
  private readonly sessionModels = new Map<SessionId, SessionModelState>();
  private initialized = false;
  private permissionApprover: AcpPermissionApprover | null;
  private questionApprover: AcpQuestionApprover | null;
  /** H2 #4 — peer capability snapshot captured from initialize
   *  response. Null until start() completes. Consumers call
   *  `getCapabilities()` to feature-gate without plumbing the raw
   *  AgentCapabilities blob through every layer. */
  private peerCapabilities: ElanousCapabilities | null = null;
  private authMethods: string[] = [];
  private readonly protocolVersions: readonly number[] | undefined;
  private readonly onFrame: AcpFrameTap | undefined;
  private readonly onTurnState: AcpAgentOpts['onTurnState'];
  private readonly turnStates = new Map<SessionId, AcpTurnState>();
  private readonly sessionConfigOptions = new Map<SessionId, SessionConfigOption[]>();
  private negotiated: number | null = null;

  constructor(opts: AcpAgentOpts) {
    this.spec = opts.backendSpec ?? getAcpBackend(opts.backendId);
    this.claudeReviewLaunch = opts.claudeReviewLaunch === true && this.spec.id === 'claude';
    this.packageRoot = opts.packageRoot;
    // WD7 — default to the session working directory; ACP agents
    // inherit the "active project" concept.
    this.cwd = opts.cwd ?? getSessionCwd();
    // Inherit env, then strip any flags that would confuse a child
    // ACP agent. CLAUDECODE / CLAUDE_CODE_* indicate the parent
    // process is already a Claude Code session; the child may
    // refuse to start nested ("nested sessions share runtime
    // resources and will crash all active sessions"). Same problem
    // hits anyone running elanous inside a `claude` terminal — strip
    // proactively. Mirrors zed's env-strip pattern for provider
    // tokens (acp.rs:232-243), generalized here for any env that
    // breaks nested agents.
    const cleanEnv: NodeJS.ProcessEnv = opts.backendSpec && opts.env ? { ...opts.env, NODE_ENV: process.env.NODE_ENV } : { ...process.env, ...opts.env };
    for (const key of Object.keys(cleanEnv)) {
      if (NESTED_AGENT_ENV_BLOCKLIST.has(key) || /^CLAUDE_CODE_/.test(key)) {
        delete cleanEnv[key];
      }
    }
    this.billingEnvScrub = scrubAcpBillingEnv(this.spec, cleanEnv);
    this.env = cleanEnv;
    this.hasCustomSpawnChild = Boolean(opts.spawnChild);
    this.spawnChild = opts.spawnChild ?? spawn;
    this.log = opts.log ?? ((m) => console.error(`[acp:${this.spec.id}] ${m}`));
    this.onCapabilities = opts.onCapabilities;
    this.permissionApprover = opts.permissionApprover ?? null;
    this.questionApprover = opts.questionApprover ?? null;
    const versions = opts.protocolVersions && opts.protocolVersions.length > 0 ? opts.protocolVersions : this.spec.protocolVersions;
    this.protocolVersions = versions && versions.length > 0 ? [...versions] : undefined;
    this.onFrame = opts.onFrame;
    this.onTurnState = opts.onTurnState;
  }

  /** Protocol version agreed at initialize (null before start()). */
  get negotiatedProtocolVersion(): number | null {
    return this.negotiated;
  }

  /** ACP-V2-NATIVE — signed-in state the peer last reported (v2 `auth/status_update`; null = not reported). */
  get authState(): AcpAuthState | null {
    return this.connection?.authState ?? null;
  }

  setPermissionApprover(approver?: AcpPermissionApprover): void {
    this.permissionApprover = approver ?? null;
  }

  setQuestionApprover(approver?: AcpQuestionApprover): void {
    this.questionApprover = approver ?? null;
  }

  /** Spawn the subprocess + run the ACP initialize handshake. Idempotent. */
  async start(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.initialized) return;

    // Resolve the binary via the local node_modules/.bin so we don't
    // depend on the user's PATH containing it. The binary is shipped
    // with the npm package we bundled.
    const resolvedBin = this.spec.id === 'agy' && !this.hasCustomSpawnChild
      ? await resolveAgyBinPath(this.spec, { cwd: this.cwd, env: this.env }, agyBinPolicy().timeoutMs, line => this.log(line))
      : this.resolveBinPath();
    signal?.throwIfAborted();
    const spawnEvent = {
      backendId: this.spec.id,
      bin: resolvedBin.path,
      cwd: this.cwd,
      ...this.billingEnvScrub,
      ...observeAcpAuthEnv(this.spec, this.env),
    };
    const billingEnvMode = this.billingEnvScrub.billingEnvScrubEnabled ? 'subscription' : 'billing-env preserved';
    const scrubbedBillingEnv = this.billingEnvScrub.scrubbedBillingEnv.join(',') || 'none';
    const forcedBillingEnv = this.billingEnvScrub.forcedBillingEnv.join(',') || 'none';
    this.log(`spawning ${resolvedBin.path} ${this.spec.args.join(' ')} (path=${resolvedBin.path}, reason=${resolvedBin.reason}, billing-env=${billingEnvMode}, scrubbed=${scrubbedBillingEnv}, forced=${forcedBillingEnv})`);
    // A missing cwd makes posix_spawn fail with a MISLEADING ENOENT
    // that blames the binary — reject with the real cause up front.
    if (this.cwd && !existsSync(this.cwd)) {
      debug.log('acp.client', 'spawn', { ...spawnEvent, success: false });
      throw new Error(`acp spawn: cwd does not exist: ${this.cwd}`);
    }
    if (!resolvedBin.ok && !this.hasCustomSpawnChild) {
      debug.log('acp.client', 'spawn', { ...spawnEvent, success: false, blocked: resolvedBin.status });
      throw new Error(`ACP_BIN_BLOCKED(${resolvedBin.status}): ${resolvedBin.detail ?? resolvedBin.path}`);
    }

    if (this.spec.id === 'claude') {
      const remaining = (claudeBackend.scrubEnv ?? []).filter(key => key in this.env);
      debug.log('acp.claude', 'auth-source', {
        apiKeyPresent: remaining.length > 0,
        source: remaining.length > 0 ? 'billing-env' : 'subscription',
      });
      if (remaining.length > 0 && process.env.NODE_ENV !== 'test' && !process.env.ELANOUS_TEST_HOME) {
        throw new Error('ACP Claude refused: billing authentication environment remains after scrub');
      }
    }

    if (this.claudeReviewLaunch) {
      const { vendorBinary } = require('../onboarding/subscription-sign-in.js') as typeof import('../onboarding/subscription-sign-in.js');
      const userHome = this.env.HOME ?? osHomedir();
      const cli = vendorBinary('claude', {
        ...this.env,
        PATH: [join(userHome, '.local', 'bin'), this.env.PATH].filter(Boolean).join(delimiter),
      });
      if (!cli) throw new Error('reviewer-bin-missing: Claude CLI not found');
      this.env.CLAUDE_CODE_EXECUTABLE = cli;
    }

    const launch = hostRuntimeLaunch(this.spec, resolvedBin.path);
    if (launch.command !== resolvedBin.path) this.log(`running ${launch.args[0]} on the host runtime ${launch.command} (no separate Node needed)`);
    const child = this.spawnChild(launch.command, launch.args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = child;
    // spawn() reports launch failures (ENOENT bin/cwd, EACCES) as an
    // ASYNC 'error' event — without a listener it becomes an uncaught
    // exception that kills the WHOLE host process (2026-07-12: a
    // discord NL-delegate with a not-yet-created cwd took down the
    // messenger runner). Fail the start() await instead, and keep the
    // listener attached so late errors only log.
    const spawned = new Promise<void>((resolve, reject) => {
      child.once('spawn', () => {
        debug.log('acp.client', 'spawn', { ...spawnEvent, success: true });
        resolve();
      });
      child.once('error', (err: Error) => {
        debug.log('acp.client', 'spawn', { ...spawnEvent, success: false, error: redactSecretText(err.message) });
        reject(new Error(`acp spawn failed: ${err.message}`));
      });
    });
    child.on('error', (err: Error) => {
      this.log(`subprocess error: ${err.message}`);
      // A replaced child (v1 reconnect after a refused v2 offer) must not tear down its successor.
      if (this.proc !== child) return;
      this.proc = null;
      this.connection = null;
      this.initialized = false;
    });
    await spawned;

    // Keep raw diagnostics in the debug log and coalesce the UI warning.
    const stderrSummary = createAcpStderrSummarizer(({ kind, count }) => {
      this.log(`stderr: ${kind} (${count}건)`);
    });
    const maxPendingStderrChars = 8 * 1024;
    let pendingStderr = '';
    const recordStderrLine = (line: string): void => {
      const clean = line.trim();
      if (!clean) return;
      const redacted = redactSecretText(clean);
      debug.log('acp.stderr', 'line', { backendId: this.spec.id, line: redacted });
      stderrSummary.push(redacted);
    };
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk: string) => {
      const lines = `${pendingStderr}${chunk}`.split('\n');
      pendingStderr = lines.pop() ?? '';
      for (const line of lines) recordStderrLine(line);
      while (pendingStderr.length > maxPendingStderrChars) {
        recordStderrLine(`${pendingStderr.slice(0, maxPendingStderrChars)} [continued]`);
        pendingStderr = pendingStderr.slice(maxPendingStderrChars);
      }
    });
    child.stderr.once('end', () => {
      recordStderrLine(pendingStderr);
      pendingStderr = '';
      stderrSummary.flush();
    });
    child.stderr.once('error', () => {
      recordStderrLine(pendingStderr);
      pendingStderr = '';
      stderrSummary.flush();
    });
    child.on('exit', (code, signal) => {
      stderrSummary.flush();
      this.log(`subprocess exited (code=${code}, signal=${signal})`);
      if (this.proc !== child && this.proc !== null) return;
      this.proc = null;
      this.connection = null;
      this.initialized = false;
      for (const wake of this.exitWaiters.splice(0)) wake();
    });

    // Convert Node streams to Web Streams the SDK expects. Bun has
    // these on the prototype; Node 18+ via .toWeb() helpers. The
    // SDK types the stream as `ReadableStream<Uint8Array>`, but
    // Node's toWeb() returns a generic ReadableStream<any>. At
    // runtime the chunks are always Uint8Array, so double-casting
    // through `unknown` is the correct TS escape hatch.
    const nodeWritable = Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>;
    const nodeReadable = Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>;
    // The tap sees the wire bytes; the SDK app sees the same frames.
    const observed = createObservedAcpStreams(nodeWritable, nodeReadable, this.onFrame);
    const stream = ndJsonStream(observed.writable, observed.readable);

    // Initialize handshake. We advertise no fs or terminal RPC capability.
    // Claude receives terminal auth support so it can advertise login methods;
    // elanous only provides a CLI hint and never executes the login. The agent
    // will refuse to use filesystem tools, which is fine for P1
    // smoke tests. P3 will add fs callbacks for real coding tasks.
    // ACP backends such as Codex require clientInfo, so identify this
    // package while retaining a safe startup path outside npm metadata.
    const clientInfo = readClientInfo();
    this.log(`initializing — clientInfo name=${clientInfo.name} version=${clientInfo.version}`);
    const clientCapabilities = this.spec.id === 'claude'
      ? { ...buildClientDeclaration(), auth: { terminal: true } }
      : buildClientDeclaration();
    // ACP-SDK-2X — negotiation is data (spec.protocolVersions): the link offers the highest
    // and speaks the answered version through that version's SDK app.
    const link = await openAcpLink(stream, {
      versions: this.protocolVersions,
      clientInfo,
      clientCapabilities,
      host: this.linkHost(),
      // ACP-V1-PEER-V2-SHIM — what a v1 peer needs to look v2: its effort suffixes and its own sign-in check.
      shim: {
        ...(this.spec.effortSuffixes ? { effortSuffixes: this.spec.effortSuffixes } : {}),
        ...(this.spec.authStatus ? { authProbe: (fresh?: boolean) => sharedAuth(`${this.resolveBinPath().path} ${JSON.stringify(this.env)}`, fresh ? 0 : this.spec.authStatus?.recheckMs ?? 0, () => this.probeVendorAuth()) } : {}),
        ...(this.spec.authStatus?.recheckMs !== undefined ? { authRecheckMs: this.spec.authStatus.recheckMs } : {}),
      },
      backendId: this.spec.id,
    });
    if (this.proc !== child) { link.close(); throw new Error('acp: subprocess exited during initialize'); }
    this.connection = link;
    const response = link.initialize as {
      protocolVersion: number;
      authMethods?: Array<{ id: string }>;
      agentCapabilities?: Parameters<typeof parsePeerCapabilities>[0];
    };
    this.negotiated = link.version;
    this.authMethods = this.spec.id === 'claude'
      ? (response.authMethods?.map(({ id }) => id) ?? [])
        .filter((id) => id === 'claude-login' || id === 'claude-ai-login')
      : [];
    this.recordCapabilities(response.agentCapabilities, link.version);
    this.initialized = true;
  }

  /** Captures the normalized peer state, then emits an isolated immutable
   *  observer snapshot. Observer failures and mutation attempts must not
   *  alter ACP capability gates or interrupt a completed negotiation. */
  private recordCapabilities(
    agentCapabilities: Parameters<typeof parsePeerCapabilities>[0],
    protocolVersion: Parameters<typeof parsePeerCapabilities>[1],
  ): void {
    const capabilities = parsePeerCapabilities(agentCapabilities, protocolVersion);
    this.peerCapabilities = capabilities;
    const snapshot: ElanousCapabilities = {
      ...capabilities,
      prompt: { ...capabilities.prompt },
      session: { ...capabilities.session },
      mcp: { ...capabilities.mcp },
      fileOps: { ...capabilities.fileOps },
      ui: { ...capabilities.ui },
      term: { ...capabilities.term },
      ask: { ...capabilities.ask },
    };
    Object.freeze(snapshot.prompt);
    Object.freeze(snapshot.session);
    Object.freeze(snapshot.mcp);
    Object.freeze(snapshot.fileOps);
    Object.freeze(snapshot.ui);
    Object.freeze(snapshot.term);
    Object.freeze(snapshot.ask);
    Object.freeze(snapshot);
    try {
      this.onCapabilities?.(snapshot);
    } catch (error) {
      // ⛔ `throw null` 같은 비-Error 예외에서 `.message` 를 읽으면 «관측 실패가 런을 죽인다».
      //    관측은 결론을 막지 않는다(리뷰 should-fix ② · 2026-08-06).
      this.log(`capability observer failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.log(`initialized — agent protocol ${capabilities.protocolVersion}, ` +
      `caps: image=${capabilities.prompt.image} ` +
      `audio=${capabilities.prompt.audio} ` +
      `loadSession=${capabilities.loadSession} ` +
      `session.fork=${capabilities.session.fork} ` +
      `session.list=${capabilities.session.list} ` +
      `session.resume=${capabilities.session.resume} ` +
      `mcp.http=${capabilities.mcp.http} ` +
      `mcp.sse=${capabilities.mcp.sse}`);
    debug.log('acp.client', 'initialized', {
      protocolVersion: capabilities.protocolVersion,
      image: capabilities.prompt.image,
      audio: capabilities.prompt.audio,
      loadSession: capabilities.loadSession,
      session: capabilities.session,
      mcp: capabilities.mcp,
    });
  }

  /** H2 #4 — peer capability snapshot. Null before start() completes,
   *  non-null after. Consumers (skill-tool, session-persistence,
   *  background-agent) feature-gate against this instead of re-parsing
   *  the wire response. */
  /** The initialize answer as the link presents it (v1-shaped; a v1 peer as the shim offers it). */
  get initializeResult(): Record<string, unknown> | null {
    return this.connection?.initialize ?? null;
  }

  /** ACP-V1-PEER-V2-SHIM — turn state of a session (idle when none was reported). */
  turnState(sessionId: SessionId): AcpTurnState {
    return this.turnStates.get(sessionId) ?? { state: 'idle' };
  }

  /** Typed config options of a session (v2 natively · `model`/`effort` built by the shim for a v1 peer). */
  getSessionConfigOptions(sessionId: SessionId): SessionConfigOption[] {
    return this.sessionConfigOptions.get(sessionId) ?? [];
  }

  /** Set one typed config option (`model`, `effort` …).
   *  SDK 2.x link `setConfigOption` (v2 natively · a v1 peer through the shim). false only when the PEER
   *  refuses (a JSON-RPC error answer) — logged so the caller shows it (ACP-PARITY-EFFORT metrics).
   *  Anything else (link without the method, transport death, a bug) throws: never a silent «effort=none».
   *  The session's options after a successful set are kept for `getSessionConfigOptions`. */
  async setSessionConfigOption(sessionId: SessionId, configId: string, value: string | boolean): Promise<boolean> {
    if (!this.connection) throw new Error('AcpAgent not started');
    let response: { configOptions?: SessionConfigOption[] | null };
    try {
      response = await this.connection.setConfigOption(sessionId, configId, value);
    } catch (error) {
      if (!isPeerRefusal(error)) throw error;
      const why = error instanceof Error ? error.message : String(error);
      this.log(`config option ${configId}=${String(value)} refused by peer (${why})`);
      debug.log('acp.client', 'config-option-refused', { backend: this.spec.id, configId, value, why }, { level: 'warn' });
      return false;
    }
    const options = Array.isArray(response.configOptions) ? response.configOptions : this.getSessionConfigOptions(sessionId);
    this.sessionConfigOptions.set(sessionId, options);
    return true;
  }

  /** The vendor CLI's own sign-in check (spec.authStatus), run with the same bin and env as the ACP child. */
  private probeVendorAuth(): Promise<AcpAuthState> {
    const check = this.spec.authStatus;
    if (!check) return Promise.resolve('unknown');
    const bin = this.resolveBinPath().path;
    return new Promise((resolveState) => {
      let out = '';
      let settled = false;
      const done = (state: AcpAuthState): void => { if (!settled) { settled = true; resolveState(state); } };
      try {
        const child = spawn(bin, [...check.args], { cwd: this.cwd, env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
        // why: the vendor's status command ignored SIGTERM and has no end of its own; nobody waits for this answer
        const timer = setTimeout(() => { child.kill('SIGKILL'); done('unknown'); }, check.probeMs);
        (timer as { unref?: () => void }).unref?.();
        child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
        child.stderr.on('data', (c: Buffer) => { out += c.toString('utf8'); });
        child.once('error', () => { clearTimeout(timer); done('unknown'); });
        child.once('close', (code) => {
          clearTimeout(timer);
          if (code === 0) done('authenticated');
          else done(new RegExp(check.signedOutPattern, 'i').test(out) ? 'unauthenticated' : 'unknown');
        });
      } catch { done('unknown'); }
    });
  }

  getCapabilities(): ElanousCapabilities | null {
    return this.peerCapabilities;
  }


  /** H2 #5 — resume a previously-minted session by calling the ACP
   *  `session/load` RPC. Gated by the peer's advertised
   *  `AgentCapabilities.loadSession`; throws
   *  `AcpLoadSessionUnsupportedError` when the peer didn't advertise
   *  support. `cwd` defaults to the agent's configured cwd; callers
   *  pass the session's original cwd from the persisted record so
   *  agent-side file tooling resolves correctly.
   *
   *  Capability advertisement at the protocol level varies per pinned
   *  backend. Tier 1 S1 (2026-04-27) verified that claude-code-acp
   *  0.16.2 advertises `loadSession: true` (acp-agent.js:73) — the
   *  earlier "all advertise false" comment in this slot drifted. The
   *  backend may still reject any concrete sessionId at runtime when
   *  the SDK can't restore the conversation, so callers handle the
   *  rejection separately (see DashboardAcpChat's stale-session
   *  recovery branch). codex-acp 0.11.1 and gemini-cli 0.38.0 still
   *  advertise loadSession: false at the time of this comment.
   */
  async loadSession(req: {
    sessionId: SessionId;
    cwd?: string;
    mcpServers?: McpServer[];
    _meta?: Record<string, unknown>;
  }): Promise<LoadSessionResponse> {
    if (!this.connection) throw new Error('AcpAgent not started');
    if (!this.peerCapabilities?.loadSession) {
      throw new AcpLoadSessionUnsupportedError(this.spec.id);
    }
    const response = await this.connection.loadSession({
      sessionId: req.sessionId,
      cwd: req.cwd ?? this.cwd,
      mcpServers: req.mcpServers ?? [],
      ...(req._meta ? { _meta: req._meta } : {}),
    });
    if (Array.isArray(response.configOptions)) this.sessionConfigOptions.set(req.sessionId, response.configOptions);
    else this.sessionConfigOptions.delete(req.sessionId);
    return response;
  }

  /** Resume an existing session without returning its previous messages.
   * The unstable SDK call is intentionally isolated here and is only reached
   * after the peer advertised the corresponding session capability. */
  async resumeSession(req: {
    sessionId: SessionId;
    cwd?: string;
    mcpServers?: McpServer[];
    _meta?: Record<string, unknown>;
  }): Promise<ResumeSessionResponse> {
    if (!this.connection) throw new Error('AcpAgent not started');
    if (!this.peerCapabilities?.session.resume) {
      throw new AcpResumeSessionUnsupportedError(this.spec.id);
    }
    debug.log('acp.client', 'session-resume', { sessionId: req.sessionId });
    const response = await this.connection.resumeSession({
      sessionId: req.sessionId,
      cwd: req.cwd ?? this.cwd,
      mcpServers: req.mcpServers ?? [],
      ...(req._meta ? { _meta: req._meta } : {}),
    });
    if (Array.isArray(response.configOptions)) this.sessionConfigOptions.set(req.sessionId, response.configOptions);
    else this.sessionConfigOptions.delete(req.sessionId);
    return response;
  }

  /** Fork an existing session into a distinct session without modifying the
   * original history. The unstable SDK call is isolated here and only reached
   * after the peer advertised the corresponding session capability. */
  async forkSession(req: {
    sessionId: SessionId;
    cwd?: string;
    mcpServers?: McpServer[];
    _meta?: Record<string, unknown>;
  }): Promise<ForkSessionResponse> {
    if (!this.connection) throw new Error('AcpAgent not started');
    if (!this.peerCapabilities?.session.fork) {
      throw new AcpForkSessionUnsupportedError(this.spec.id);
    }
    debug.log('acp.client', 'session-fork', { sessionId: req.sessionId });
    return this.connection.forkSession({
      sessionId: req.sessionId,
      cwd: req.cwd ?? this.cwd,
      mcpServers: req.mcpServers ?? [],
      ...(req._meta ? { _meta: req._meta } : {}),
    });
  }

  /** Return one cursor-addressable page of the peer's sessions. The caller
   * follows `nextCursor` when it needs additional pages. */
  async listSessions(req: { cursor?: string; cwd?: string } = {}): Promise<ListSessionsResponse> {
    if (!this.connection) throw new Error('AcpAgent not started');
    if (!this.peerCapabilities?.session.list) {
      throw new AcpListSessionsUnsupportedError(this.spec.id);
    }
    const response = await this.connection.listSessions({
      cursor: req.cursor,
      cwd: req.cwd ?? this.cwd,
    });
    debug.log('acp.client', 'session-list', {
      hasCursor: req.cursor !== undefined,
      sessionCount: response.sessions.length,
    });
    return response;
  }

  /** Begin a new session in the configured cwd. Returns the agent-
   *  assigned sessionId — caller stores this for follow-up turns. */
  async newSession(meta?: Record<string, unknown>, mcpServers: McpServer[] = []): Promise<SessionId> {
    if (!this.connection) throw new Error('AcpAgent not started');
    let response;
    try {
      response = await this.connection.newSession({
        cwd: this.cwd,
        mcpServers,
        ...(meta ? { _meta: meta } : {}),
      });
    } catch (error) {
      if (this.spec.id === 'claude'
        && (this.authMethods.includes('claude-login') || this.authMethods.includes('claude-ai-login'))
        && error instanceof RequestError
        && error.code === RequestError.authRequired().code) {
        debug.log('acp.client', 'auth-required', { backendId: this.spec.id, methods: this.authMethods });
        throw new AcpAuthRequiredError(this.spec.id);
      }
      throw error;
    }
    // Claude's model selector is a config option; other peers may still use
    // the legacy models extension. Keep their behavior unchanged.
    const models = this.spec.id === 'claude'
      ? claudeModelState(response.configOptions)
      : (response as typeof response & { models?: SessionModelState }).models;
    if (models) this.sessionModels.set(response.sessionId, models);
    if (Array.isArray(response.configOptions)) this.sessionConfigOptions.set(response.sessionId, response.configOptions);
    this.log(`new session ${response.sessionId}`);
    debug.log('acp.client', 'session-new', { sessionId: response.sessionId });
    return response.sessionId;
  }

  /** Model catalog for a session (available models + current), or undefined
   *  when the backend didn't advertise model selection. */
  getSessionModels(sessionId: SessionId): SessionModelState | undefined {
    return this.sessionModels.get(sessionId);
  }

  /** Set the active model for a session by concrete modelId (raw primitive).
   *  Claude uses `session/set_config_option`; other peers retain their
   *  existing UNSTABLE `session/set_model` extension. */
  async setSessionModel(sessionId: SessionId, modelId: string): Promise<void> {
    if (!this.connection) throw new Error('AcpAgent not started');
    if (this.spec.id === 'claude') {
      const response = await this.connection.setConfigOption(sessionId, 'model', modelId);
      const models = claudeModelState(response.configOptions);
      if (models) this.sessionModels.set(sessionId, models);
    } else {
      await this.connection.request('session/set_model', { sessionId, modelId });
      const state = this.sessionModels.get(sessionId);
      if (state) this.sessionModels.set(sessionId, { ...state, currentModelId: modelId });
    }
  }

  /** Select a session model by a tier alias (e.g. "opus"/"sonnet"/"haiku").
   *  Resolves against the session's advertised models with a lenient
   *  includes-match, then applies it. Returns the picked model, or null when
   *  no model matched or the backend advertises none / rejects the change —
   *  callers stay on the backend default in that case rather than failing hard. */
  async selectSessionModel(sessionId: SessionId, alias: string): Promise<ModelInfo | null> {
    const state = this.sessionModels.get(sessionId);
    if (!state || state.availableModels.length === 0) return null;
    const q = alias.trim().toLowerCase();
    // A full model id names a display option too: `claude-sonnet-5-5` ↔ «Sonnet 5.5» (claude-agent-acp lists aliases with display names).
    const slug = (s: string): string => s.toLowerCase().replace(/^claude-/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const versionOf = (s: string): string | null => {
      const cleaned = s.toLowerCase().replace(/-\d{8}(?=$|[^0-9])/g, '');
      const m = cleaned.match(/(?:^|[-.\s])(\d+(?:[.-]\d+)?)(?=$|[-.\s[])/);
      return m ? m[1]!.replace(/\./g, '-') : null;
    };
    const qVer = versionOf(q);
    const versionMatches = (m: ModelInfo): boolean => {
      if (!qVer) return true;
      const idVer = versionOf(m.modelId);
      const nameVer = versionOf(m.name);
      if (idVer !== null && idVer !== qVer) return false;
      if (nameVer !== null && nameVer !== qVer) return false;
      return idVer === qVer || nameVer === qVer;
    };
    const pick = state.availableModels.find((m) => m.modelId.toLowerCase() === q)
      ?? state.availableModels.find((m) => slug(m.name) === slug(q) || slug(m.modelId) === slug(q))
      ?? state.availableModels.find((m) =>
        versionMatches(m) && (
          m.modelId.toLowerCase().includes(q) ||
          m.name.toLowerCase() === q ||
          m.name.toLowerCase().includes(q)
        ),
      );
    if (!pick) return null;
    if (pick.modelId === state.currentModelId) return pick; // already active
    try { await this.setSessionModel(sessionId, pick.modelId); }
    catch (e) { this.log(`${this.spec.id === 'claude' ? 'model selection' : 'set_model'} failed (${(e as Error).message}) — staying on default`); return null; }
    return pick;
  }

  /** Send a prompt for an existing session and wait for the turn to
   *  resolve. `onUpdate` receives each session update (text chunk,
   *  tool call, etc.) as it arrives — stream into your UI from there.
   *
   *  Follow-up #4 — `meta` rides the ACP `PromptRequest._meta` field so
   *  peers that speak the Zed subagent-meta extension (or any other
   *  `_meta`-based extension) can auto-recognize. Omit when no
   *  extension data is being forwarded. */
  async prompt(
    sessionId: SessionId,
    blocks: ContentBlock[],
    onUpdate: AcpUpdateCallback,
    meta?: Record<string, unknown>,
  ): Promise<AcpPromptResult> {
    if (!this.connection) throw new Error('AcpAgent not started');
    if (this.pendingBySession.has(sessionId)) {
      throw new Error(`Session ${sessionId} already has a turn in flight`);
    }
    const chars = blocks.reduce((total, block) => total + ('text' in block && typeof block.text === 'string' ? block.text.length : 0), 0);
    const startedAt = Date.now();
    const observation = observeAcpTurn(this.spec.id, sessionId, this.sessionModels.get(sessionId)?.currentModelId ?? null);
    this.pendingBySession.set(sessionId, { onUpdate: (update) => {
      observation.update(update);
      onUpdate(update);
    }, agentChars: 0 });
    debug.log('acp.client', 'prompt-start', { sessionId, chars });
    try {
      const req: { sessionId: SessionId; prompt: ContentBlock[]; _meta?: Record<string, unknown> } = {
        sessionId,
        prompt: blocks,
      };
      if (meta !== undefined) req._meta = meta;
      const response = await this.connection.prompt(req);
      observation.complete(response.stopReason);
      debug.log('acp.client', 'prompt-end', {
        sessionId,
        stopReason: response.stopReason,
        durationMs: Date.now() - startedAt,
        agentChars: this.pendingBySession.get(sessionId)?.agentChars ?? 0,
        performer: resolveAcpClientTurnPerformer(this.spec.id),
      });
      return response;
    } catch (error) {
      // grok 구독 OAuth 만료는 «일반 실패처럼» 올라온다 — 문면만 보면 사용자가
      // 자기 프롬프트를 의심한다. 백엔드가 grok 일 때만 감지해서 실행 가능한
      // 한 줄을 잇는다. ⛔ 여기서 `grok login` 을 «자동으로 띄우지 않는다** —
      // 턴 도중에 브라우저를 여는 것은 침습적이라 codex 의 실배선
      // (codex-app-server-agent.ts:1457)도 힌트만 낸다. 실제 로그인 구동은
      // 사용자가 부르는 `elanous acp login grok` 이 소유한다.
      observation.fail(error);
      const grokAuthFailure = this.spec.id === 'grok' && isGrokAuthError(error);
      debug.log('acp.client', 'prompt-failed', {
        sessionId,
        durationMs: Date.now() - startedAt,
        agentChars: this.pendingBySession.get(sessionId)?.agentChars ?? 0,
        error: redactSecretText(error instanceof Error ? error.message : String(error)),
        ...(grokAuthFailure ? { authFailure: 'grok-oauth' } : {}),
      });
      if (grokAuthFailure) {
        const original = error instanceof Error ? error.message : String(error);
        throw new Error(`${original} · ${grokAuthHint()}`, { cause: error });
      }
      // claude-agent-acp may create a session before Claude Code checks the
      // saved login. The same authRequired rejection can arrive on prompt.
      if (this.spec.id === 'claude'
        && (this.authMethods.includes('claude-login') || this.authMethods.includes('claude-ai-login'))
        && error instanceof RequestError
        && error.code === RequestError.authRequired().code) {
        debug.log('acp.client', 'auth-required', { backendId: this.spec.id, methods: this.authMethods });
        throw new AcpAuthRequiredError(this.spec.id);
      }
      throw error;
    } finally {
      observation.emit();
      this.pendingBySession.delete(sessionId);
    }
  }

  /** Inject text blocks into a live elanous ACP turn when the peer supports
   *  the elanous/session/steer extension. */
  async steer(sessionId: SessionId, blocks: readonly ContentBlock[]): Promise<boolean> {
    if (!this.connection) return false;
    const text = blocks
      .filter((block): block is ContentBlock & { type: 'text'; text: string } =>
        'text' in block && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n');
    if (text.trim().length === 0) return false;
    try {
      const response = await this.connection.request('elanous/session/steer', { sessionId, text }) as {
        accepted?: unknown;
      };
      return response?.accepted === true;
    } catch (error) {
      if (!isUnsupportedSteerMethodError(error)) throw error;
      debug.log('acp.steer', 'unsupported', { sessionId });
      return false;
    }
  }

  /** ACP-LLM-PR2 — a vendor extension request (`_session/steering`, `_session/goal` …) on the live connection. */
  async extRequest(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.connection) throw new Error('AcpAgent not started');
    return await this.connection.request(method, params);
  }

  /** Cancel an in-flight turn. Notifies the agent; the corresponding
   *  prompt() resolves with stopReason='cancelled'. */
  async cancel(sessionId: SessionId): Promise<void> {
    if (!this.connection) return;
    await this.connection.cancel(sessionId);
  }

  private readonly exitWaiters: Array<() => void> = [];

  /** ACP-NATIVE-LLM — resolves when the running subprocess exits (at once when none runs).
   *  A child that dies mid-turn may leave its prompt request unanswered; callers race this. */
  whenExited(): Promise<void> {
    if (!this.proc) return Promise.resolve();
    return new Promise((resolve) => { this.exitWaiters.push(resolve); });
  }

  /** ACP-NATIVE-LLM — subprocess pid while it runs (a warm pool reads RSS for its memory cap). */
  get pid(): number | null { return this.proc?.pid ?? null; }

  /** ACP-NATIVE-LLM — true while the subprocess runs and initialize completed (a pooled agent is reusable). */
  get alive(): boolean { return this.initialized && this.proc !== null && this.connection !== null; }

  /** ACP-NATIVE-LLM — release a finished session (`session/close`) so a long-lived
   *  agent does not keep every one-shot call's history. Best effort: a peer that
   *  does not advertise close, or refuses it, changes nothing. */
  async closeSession(sessionId: SessionId): Promise<boolean> {
    this.sessionModels.delete(sessionId);
    this.sessionConfigOptions.delete(sessionId);
    this.turnStates.delete(sessionId);
    if (!this.connection || !this.peerCapabilities?.session.close) return false;
    try { await this.connection.closeSession(sessionId); return true; }
    catch (error) { this.log(`session/close failed (${error instanceof Error ? error.message : String(error)})`); return false; }
  }

  /** Kill the subprocess + close the connection. After stop(), the
   *  agent must be start()ed again before further calls. */
  /** The child `stop()` asked to end, until it did. */
  private leaving: { exitCode: number | null; signalCode: NodeJS.Signals | null; once(event: 'exit', fn: () => void): unknown; kill(signal: NodeJS.Signals): boolean } | null = null;

  /** After `stop()`: resolves once the child is really gone. One that is still there after `ms` is killed. */
  async gone(ms: number): Promise<void> {
    const proc = this.leaving;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* already gone */ } resolve(); }, ms);
      proc.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }

  async stop(): Promise<void> {
    if (this.proc) {
      this.leaving = this.proc;
      this.proc.kill('SIGTERM');
      this.proc = null;
    }
    // The link closes when the killed child's stdio ends (as the SDK 1.5 connection did) —
    // closing it here would reject an abandoned prompt synchronously inside the caller's teardown.
    this.connection = null;
    this.initialized = false;
    this.authMethods = [];
    this.negotiated = null;
    this.pendingBySession.clear();
  }

  /** What the link calls back into: v1-shaped updates, permissions and vendor notifications. */
  private linkHost(): AcpLinkHost {
    return {
      // Routes session updates to the per-session callback. If the
      // update arrives outside any pending prompt window (rare —
      // usually agent-initiated state updates), drop it with a log.
      sessionUpdate: (sessionId: SessionId, update: SessionUpdate): void => {
        const pending = this.pendingBySession.get(sessionId);
        if (!pending) {
          this.log(`session update for ${sessionId} with no pending turn — dropping`);
          return;
        }
        try {
          pending.agentChars += agentUpdateChars(update);
          pending.onUpdate(update);
        } catch (err: any) {
          this.log(`onUpdate handler threw: ${err?.message ?? err}`);
        }
      },

      extNotification: (method: string, params: Record<string, unknown>): void => {
        try {
          if (this.spec.id === 'claude' && method === '_auth/status_update') {
            const status = params.authStatus as { kind?: unknown } | null | undefined;
            if (status && typeof status === 'object' && 'kind' in status
              && ['account', 'api_key', 'gateway', 'external', 'none'].includes(String(status.kind))) {
              debug.log('acp.client', 'auth-status', { backendId: this.spec.id, kind: status.kind });
            }
            return;
          }
          debug.log('acp.client', 'ext-notification', {
            backendId: this.spec.id,
            method,
            paramsBytes: Buffer.byteLength(JSON.stringify(params), 'utf8'),
          });
        } catch {
          // Observation must not reject a vendor notification.
        }
      },

      requestPermission: async (
        params: RequestPermissionRequest,
      ): Promise<RequestPermissionResponse> => {
        const title = params.toolCall.title ?? 'ACP tool call';

        // AU5 — detect a structured question piggybacked on the
        // permission request. Subprocesses that emit toolCall.kind
        // === 'ask-user-question' (OR set rawInput.__elanousQuestion:
        // true with a questions array) route through the dashboard's
        // AskUserQuestion modal instead of a yes/no prompt. Graceful
        // fallback to the normal permission flow if the question
        // approver is unwired or detection doesn't trigger.
        const questionReq = extractAcpQuestion(params, this.spec.id);
        if (questionReq && this.questionApprover) {
          try {
            const answer = await this.questionApprover(questionReq);
            if (answer.cancelled) return { outcome: { outcome: 'cancelled' } };
            // Map the selected label to an ACP option id so the
            // subprocess sees a normal "selected" outcome even though
            // the UI was a richer question. We pick the first allow-
            // ish option (AU4-style best-effort).
            const picked = chooseAcpPermissionOption(params.options, true);
            if (!picked) return { outcome: { outcome: 'cancelled' } };
            return { outcome: { outcome: 'selected', optionId: picked } };
          } catch (err: any) {
            this.log(`AU5 question approver threw: ${err?.message ?? err} — falling back to permission approver`);
            // fall through
          }
        }

        const approver = this.permissionApprover;
        if (!approver) {
          this.log(`auto-cancelling permission for ${JSON.stringify(title)} — no permission approver configured`);
          return { outcome: { outcome: 'cancelled' } };
        }
        const approved = await approver({
          backendId: this.spec.id,
          sessionId: params.sessionId,
          title,
          kind: params.toolCall.kind ?? undefined,
          rawInput: params.toolCall.rawInput,
          options: params.options,
          ...(params.toolCall._meta ? { toolCallMeta: params.toolCall._meta as Record<string, unknown> } : {}),
        });
        const optionId = chooseAcpPermissionOption(params.options, approved);
        if (!optionId) return { outcome: { outcome: 'cancelled' } };
        return { outcome: { outcome: 'selected', optionId } };
      },

      turnState: (sessionId: SessionId, state: AcpTurnState): void => {
        this.turnStates.set(sessionId, state);
        try { this.onTurnState?.(sessionId, state); } catch { /* observers never break the turn */ }
      },
      authState: (state: AcpAuthState): void => {
        debug.log('acp.client', 'auth-state', { backendId: this.spec.id, state });
      },
    };
  }

  private resolveBinPath(): AcpBinResolution {
    const opts = { cwd: this.cwd, env: this.env };
    if (!this.claudeReviewLaunch) return resolveAcpBinPath(this.spec, opts);
    return resolveReviewAcpBinPath(this.spec, { ...opts, homedir: this.env.HOME, packageRoot: this.packageRoot });
  }
}

export type AcpBinResolveStatus =
  | 'configured'
  | 'installed-node-modules'
  | 'extra-candidate'
  | 'path'
  | 'configured-missing'
  | 'configured-not-executable'
  | 'binary-missing'
  | 'binary-not-executable';

export interface AcpBinResolution {
  readonly ok: boolean;
  readonly path: string;
  readonly status: AcpBinResolveStatus;
  /** Compatibility reason for existing spawn log consumers. */
  readonly reason: 'configured' | 'configured-missing' | 'default';
  readonly detail?: string;
  readonly nonExecutableCandidates?: readonly string[];
}

export interface ResolveAcpBinPathOpts {
  /** Override configured binary path (`null` bypasses user config for isolated tests). */
  readonly configuredPath?: string | null;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Explicit package/workspace roots whose `node_modules/.bin/<command>` are searched. */
  readonly installRoots?: readonly string[];
  /** This package's root (default: the root this file ships in) — searched before cwd. Tests pass a fixture. */
  readonly packageRoot?: string;
  /** Review launches must not silently use an adapter from the working checkout. */
  readonly excludeWorkspaceCandidates?: boolean;
  readonly homedir?: string;
  readonly platform?: NodeJS.Platform;
  readonly checkExecutable?: (path: string) => 'executable' | 'not-executable' | 'missing';
}

export function resolveReviewAcpBinPath(
  spec: Pick<AcpBackendSpec, 'id' | 'command' | 'extraBinCandidates'>,
  opts: ResolveAcpBinPathOpts = {},
): AcpBinResolution {
  const reviewOpts = { ...opts, excludeWorkspaceCandidates: true };
  const discovered = resolveAcpBinPath(spec, { ...reviewOpts, configuredPath: null });
  if (discovered.status === 'installed-node-modules') return discovered;
  const configured = resolveAcpBinPath(spec, reviewOpts);
  return configured.status === 'configured-missing' ? discovered : configured;
}

function defaultCheckExecutable(candidate: string): 'executable' | 'not-executable' | 'missing' {
  try {
    const st = statSync(candidate);
    if (!st.isFile()) return 'not-executable';
  } catch {
    return 'missing';
  }
  try {
    accessSync(candidate, fsConstants.X_OK);
    return 'executable';
  } catch {
    return 'not-executable';
  }
}

function collectNodeModulesBinCandidates(roots: readonly string[], command: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const maxAscend = 6; // not-policy: directory ancestor walk safety bound · 출처: src/acp/client.ts resolveBinPath
  for (const rawRoot of roots) {
    if (!rawRoot) continue;
    let cur = resolve(rawRoot);
    for (let depth = 0; depth < maxAscend; depth += 1) {
      const candidate = join(cur, 'node_modules', '.bin', command);
      if (!seen.has(candidate)) {
        seen.add(candidate);
        out.push(candidate);
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return out;
}

/**
 * ACP-BIN-RESOLVE: resolve an ACP backend binary cleanly with executable verification:
 *   1. Explicit configured binary path (`acp.binaryPaths[id]`)
 *   2. Direct path if `spec.command` contains a path separator
 *   3. Installed `node_modules/.bin/<command>` in this package's root
 *   4. `spec.extraBinCandidates` (with `~/` expansion)
 *   5. Installed `node_modules/.bin/<command>` in cwd / process.cwd
 *   6. `PATH` directories
 * Distinguishes `binary-missing` vs `binary-not-executable` (and `configured-missing` vs
 * `configured-not-executable`) so callers can fail closed or fall back to an approved reviewer.
 */
export function resolveAcpBinPath(
  spec: Pick<AcpBackendSpec, 'id' | 'command' | 'extraBinCandidates'>,
  opts: ResolveAcpBinPathOpts = {},
): AcpBinResolution {
  const check = opts.checkExecutable ?? defaultCheckExecutable;
  const configuredPath = opts.configuredPath !== undefined
    ? (opts.configuredPath ?? undefined)
    : getUserConfig().acp.binaryPaths?.[spec.id];

  if (configuredPath) {
    const state = check(configuredPath);
    if (state === 'executable') {
      return { ok: true, path: configuredPath, status: 'configured', reason: 'configured' };
    }
    if (state === 'not-executable') {
      return {
        ok: false,
        path: configuredPath,
        status: 'configured-not-executable',
        reason: 'configured-missing',
        detail: `configured ACP binary is not executable: ${configuredPath}`,
        nonExecutableCandidates: [configuredPath],
      };
    }
    return {
      ok: false,
      path: configuredPath,
      status: 'configured-missing',
      reason: 'configured-missing',
      detail: `configured ACP binary not found: ${configuredPath}`,
    };
  }

  // Direct absolute or relative command path (e.g. `/bin/sleep` or `./bin/fake-acp`).
  if (isAbsolute(spec.command) || spec.command.includes('/') || spec.command.includes('\\')) {
    const direct = isAbsolute(spec.command) ? spec.command : resolve(opts.cwd ?? process.cwd(), spec.command);
    const state = check(direct);
    if (state === 'executable') {
      return { ok: true, path: direct, status: 'configured', reason: 'default' };
    }
    if (state === 'not-executable') {
      return {
        ok: false,
        path: direct,
        status: 'binary-not-executable',
        reason: 'default',
        detail: `ACP binary is not executable: ${direct}`,
        nonExecutableCandidates: [direct],
      };
    }
    return {
      ok: false,
      path: direct,
      status: 'binary-missing',
      reason: 'default',
      detail: `ACP binary not found: ${direct}`,
    };
  }

  const nonExecutable: string[] = [];
  // ACP-BIN-OWN-PACKAGE-FIRST — our own package root comes first: an installed eln started inside a git checkout
  // (seat cwd = a repo worktree) must spawn the adapter it shipped with, not the checkout's copy (12-05 gcp1: eln OP
  // 0.4.6 spawned seats/OP/node_modules/.bin/claude-agent-acp · seats/UX still holds 0.81.2 = ACP v1).
  const packageRoot = opts.packageRoot ?? resolve(import.meta.dir, '../..');
  const packageCandidates = opts.installRoots !== undefined
    ? opts.installRoots.map(r => join(resolve(r), 'node_modules', '.bin', spec.command))
    : collectNodeModulesBinCandidates([packageRoot], spec.command);
  const home = opts.homedir ?? osHomedir();
  const extraCandidates = (spec.extraBinCandidates ?? []).map(raw => raw.startsWith('~/') ? join(home, raw.slice(2)) : raw);
  const fallbackRoots = [
    ...(opts.cwd ? [opts.cwd] : []),
    process.cwd(),
  ].filter(root => resolve(root) !== resolve(packageRoot));
  const fallbackCandidates = opts.installRoots !== undefined || opts.excludeWorkspaceCandidates
    ? []
    : collectNodeModulesBinCandidates(fallbackRoots, spec.command);

  const windows = (opts.platform ?? process.platform) === 'win32';
  const withWindowsSuffix = (candidates: string[]) => windows ? candidates.flatMap(c => [c + '.cmd', c]) : candidates;
  const candidateGroups = [
    { candidates: withWindowsSuffix(packageCandidates), status: 'installed-node-modules' },
    { candidates: extraCandidates, status: 'extra-candidate' },
    { candidates: withWindowsSuffix(fallbackCandidates), status: 'installed-node-modules' },
  ] as const;
  for (const { candidates, status } of candidateGroups) {
    for (const candidate of candidates) {
      const state = check(candidate);
      if (state === 'executable') return { ok: true, path: candidate, status, reason: 'default' };
      if (state === 'not-executable') nonExecutable.push(candidate);
    }
  }

  const pathEnv = opts.env?.PATH ?? process.env.PATH ?? '';
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, spec.command);
    const state = check(candidate);
    if (state === 'executable') {
      return { ok: true, path: candidate, status: 'path', reason: 'default' };
    }
    if (state === 'not-executable') nonExecutable.push(candidate);
  }

  if (nonExecutable.length > 0) {
    return {
      ok: false,
      path: spec.command,
      status: 'binary-not-executable',
      reason: 'default',
      detail: `ACP binary "${spec.command}" found but not executable (${nonExecutable.join(', ')})`,
      nonExecutableCandidates: nonExecutable,
    };
  }

  return {
    ok: false,
    path: spec.command,
    status: 'binary-missing',
    reason: 'default',
    detail: `ACP binary "${spec.command}" not found in installed node_modules/.bin or PATH`,
  };
}

export async function resolveAgyBinPath(
  spec: Pick<AcpBackendSpec, 'id' | 'command' | 'extraBinCandidates'>,
  opts: ResolveAcpBinPathOpts = {},
  timeoutMs = agyBinPolicy().timeoutMs,
  log: (line: string) => void = () => {},
): Promise<AcpBinResolution> {
  const skipped = new Set<string>();
  const held: string[] = [];
  let otherFailures = 0;
  let configuredPath = opts.configuredPath !== undefined ? opts.configuredPath : getUserConfig().acp.binaryPaths?.[spec.id] ?? null;
  let currentSpec = spec;
  // Every known candidate is probed at once (results land in the probe cache) — several held copies cost one launch
  // timeout, not one each; the loop below still walks them in policy order.
  // Probes still running once a candidate is chosen (or all are held) are killed on the way out.
  const check = opts.checkExecutable ?? defaultCheckExecutable;
  const home = opts.homedir ?? osHomedir();
  const leftovers = new AbortController();
  const started: Promise<unknown>[] = [];
  const env = opts.env as NodeJS.ProcessEnv | undefined;
  for (const raw of [...(configuredPath ? [configuredPath] : []), ...(spec.extraBinCandidates ?? [])]) {
    const candidate = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
    if (isAbsolute(candidate) && check(candidate) === 'executable') started.push(probeAgyBin(candidate, timeoutMs, env, leftovers.signal));
  }
  try { while (true) {
    const r = resolveAcpBinPath(currentSpec, { ...opts, configuredPath, checkExecutable: p => skipped.has(resolve(p)) ? 'missing' : check(p) });
    if (!r.ok) {
      if (held.length && !otherFailures && r.status !== 'binary-not-executable') {
        const error = new Error(`gatekeeper-held: ${held.join(', ')}; launch did not respond within ${timeoutMs}ms; policy remedy: ${agyBinPolicy().remedy}`) as Error & { code: string };
        error.code = 'AGY_GATEKEEPER_HELD';
        throw error;
      }
      return r;
    }
    const path = resolve(r.path);
    let result = await probeAgyBin(path, timeoutMs, env, leftovers.signal);
    // Another caller's pick killed the probe we shared — ours is still owed an answer.
    // A re-probe started here carries our own signal (aborted only after this loop), so this ends.
    while (result === 'aborted') result = await probeAgyBin(path, timeoutMs, env, leftovers.signal);
    if (result === 'ok') { log(`agy selected=${path} skipped=${held.join(',') || 'none'}`); return { ...r, path }; }
    skipped.add(path);
    if (result === 'gatekeeper-held') {
      held.push(path);
      log(`agy skipped=${path} reason=gatekeeper-held (policy launch timeout ${timeoutMs}ms; possible cause; remedy: ${agyBinPolicy().remedy})`);
    } else { otherFailures++; log(`agy skipped=${path} reason=version-probe-error`); }
    if (r.status === 'configured') {
      if (configuredPath) configuredPath = null;
      else currentSpec = { ...currentSpec, command: 'agy' };
    }
  } } finally {
    // Kill the probes nobody needs now and wait until they are reaped — none outlives this call.
    leftovers.abort();
    await Promise.allSettled(started);
  }
}

export function chooseAcpPermissionOption(options: PermissionOption[], approved: boolean): string | null {
  const preferredKinds = approved
    ? ['allow_once', 'allow_always']
    : ['reject_once', 'reject_always'];
  for (const kind of preferredKinds) {
    const option = options.find(o => o.kind === kind);
    if (option) return option.optionId;
  }
  return null;
}

/** AU5 — heuristic: detect a structured question piggybacked on
 *  a request_permission call. Two signal paths:
 *    1. `toolCall.kind === 'ask-user-question'` (future-standard name)
 *    2. `toolCall.rawInput.__elanousQuestion === true` with a
 *       `questions: [...]` array (opt-in extension)
 *  Returns null when neither matches. Stays side-effect-free so the
 *  normal permission path is unchanged when ACP subprocesses don't
 *  speak this extension. Exported for tests + the dashboard adapter. */
export function extractAcpQuestion(
  params: RequestPermissionRequest,
  backendId: string,
): AcpQuestionRequest | null {
  const kind = String(params.toolCall.kind ?? '');
  const raw = params.toolCall.rawInput as { __elanousQuestion?: boolean; questions?: unknown } | undefined;

  const hasKind = kind === 'ask-user-question' || kind === 'ask_user_question';
  const hasMarker = !!(raw && raw.__elanousQuestion === true);
  if (!hasKind && !hasMarker) return null;

  const arr = raw && Array.isArray(raw.questions) ? raw.questions : null;
  if (!arr || arr.length === 0) return null;

  // Shallow-copy with defensive picks so a malformed question from
  // the subprocess can't crash our modal.
  const questions: AcpQuestionRequest['questions'] = [];
  for (const q of arr as Array<Record<string, unknown>>) {
    if (!q || typeof q !== 'object') continue;
    const id = typeof q.id === 'string' && q.id ? q.id : `q${questions.length + 1}`;
    const header = typeof q.header === 'string'
      ? q.header.length > 12
        ? `${q.header.slice(0, q.header.charCodeAt(10) >= 0xd800 && q.header.charCodeAt(10) <= 0xdbff && q.header.charCodeAt(11) >= 0xdc00 && q.header.charCodeAt(11) <= 0xdfff ? 10 : 11)}…`
        : q.header
      : 'Choice';
    if (typeof q.header === 'string' && q.header.length > 12) {
      debug.log('acp.client', 'question-header-truncated', {
        originalLength: q.header.length,
        retainedLength: header.length,
      });
    }
    const question = typeof q.question === 'string' ? q.question : '(no question text)';
    const options = Array.isArray(q.options)
      ? (q.options as Array<Record<string, unknown>>)
          .filter(o => o && typeof o.label === 'string')
          .map(o => ({
            label: String(o.label),
            description: typeof o.description === 'string' ? o.description : '',
            preview: typeof o.preview === 'string' ? o.preview : undefined,
          }))
          .slice(0, 4)
      : [];
    if (options.length < 2) continue;  // skip ill-formed
    questions.push({
      id,
      header,
      question,
      options,
      multiSelect: !!q.multiSelect,
      includeOther: q.includeOther !== false,
    });
  }
  if (questions.length === 0) return null;

  return {
    backendId,
    sessionId: params.sessionId,
    questions: questions.slice(0, 3),
  };
}
