// ACP-NATIVE-LLM — warm pool of ACP agent processes for one backend.
//
// Why: a cold call pays spawn + initialize + session/new (agy 1.5.20: ~2.1 s of a
// ~6 s «1+1» call, measured 12-03). The pool keeps the process alive between calls
// and pre-opens the next session with the last call's session `_meta`, so a
// repeated caller (same system prompt) skips both.
//
// Policy (one machine first — 대표 12-02): workers and memory cap follow total RAM;
// 16 GB → 1 worker. A call holds one worker; extra callers wait in a FIFO queue.
// A worker over its memory cap or call budget is recycled when it is released.
// After a route-away failure (sign-in, quota, start hang) the backend cools down
// and calls fail fast with the same error until the window ends.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { AcpAgent, type AcpAgentOpts, type AcpPermissionApprovalRequest } from '../../acp/client.js';
import { v1InitializeResult } from '../../acp/acp-v2-shapes.js';
import { processTreeRssBytes } from '../../platform/process-tree-probe.js';
import { debug } from '../../debug/log.js';
import { liveRelayPolicy } from '../brain-relay/policy.js';
import type { AcpLlmBackendProfile } from './backends.js';
import type { AcpMcpServerEntry, BridgeRoute } from './mcp-bridge.js';
import { AcpLlmError, classifyAcpLlmError, redactAcpReasonText } from './errors.js';
import { FailureBurstDetector, type FailureBurstAlarm } from './burst-alarm.js';

export interface AcpPoolPolicy {
  maxWorkers: number;
  /** Stop a worker idle this long (ms). */
  idleMs: number;
  /** Recycle a worker whose process-tree RSS exceeds this (MB) when released. */
  memoryCapMb: number;
  /** Recycle a worker after this many calls. */
  maxCallsPerWorker: number;
  /** initialize must answer within this (ms) — the start probe. */
  startProbeMs: number;
  /** session/new (+ model select) must answer within this (ms). */
  sessionOpenMs: number;
  /** One answer must finish within this (ms) unless the caller sets `streamTotalTimeoutMs`. */
  answerMs: number;
  /** Cool-down per route-away kind (ms) when the backend names no reset time. */
  cooldownMs: { auth_required: number; quota: number; handshake_hang: number; not_installed: number };
  /** ACP-LLM-PR2 — a turn waiting for the caller's tool results gives up after this (ms) and frees its worker. */
  toolResultWaitMs: number;
  /** Tool calls arriving this close together (ms) go up as one batch (parallel tool calls). */
  toolCoalesceMs: number;
  /** Conversation sessions kept open per worker for the next turn (more are closed; a persisted one is resumed later). */
  liveSessionsPerWorker: number;
  /** Conversations remembered for continuation (oldest forgotten first). */
  conversationsKept: number;
  /** ACP-PARITY-WARM-POOL — a stopped worker still running this long after SIGTERM gets SIGKILL (its own pid only). */
  stopGraceMs: number;
  /** ACP-MCP-TOOL-LOSS — a backend that reads our tool list while it opens a session (`mcp.listsOnSessionOpen`) has read it
   *  by the time the session is open; past this grace (ms) it started without our tools and the session is not used. */
  mcpListGraceMs: number;
}

const GB = 1024 ** 3;

/** Pool policy from machine RAM. 16 GB (the common single machine) → one worker. */
/** graphs/policies/acp-pool.yaml (ACP-POOL-STOP-GRACE-POLICY). */
export const acpPoolPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'acp-pool.yaml');
/** SIGTERM → SIGKILL grace for a pooled ACP child, from graphs/policies/acp-pool.yaml `stop_grace_ms` (a positive number). */
export function acpPoolStopGraceMs(path: string = acpPoolPolicyPath()): number { return poolMs('stop_grace_ms', 3_000, path); }

/** One positive number of the policy file. `fallbackMs` is used only when the file cannot be read or has no valid value (the file is the source). */
/** Prefix of the stores the brain relay keeps its questions in · empty or unreadable = the usual store. */
export function relayStorePrefix(path: string = acpPoolPolicyPath()): string {
  try { const v = (parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown> | null)?.relay_store_prefix; return typeof v === 'string' ? v : ''; }
  catch { return ''; }
}

/** One question and no conversation: this process keeps it in the relay's store of the day, not in the store of the person, which is loaded whole at every start. */
export const oneoffStoreName = (): string | null => { const prefix = relayStorePrefix(); return prefix ? `${prefix}-${new Date().toLocaleDateString('sv-SE')}` : null; };

function poolMs(key: string, fallbackMs: number, path: string = acpPoolPolicyPath()): number {
  try {
    const doc = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
    const ms = doc?.[key];
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) return ms;
    debug.log('llm.acp', 'pool-policy-invalid', { path, key, fallbackMs }, { level: 'warn' });
  } catch (err) {
    debug.log('llm.acp', 'pool-policy-unreadable', { path, message: err instanceof Error ? err.message : String(err), fallbackMs: fallbackMs }, { level: 'warn' });
  }
  return fallbackMs;
}

export function defaultPoolPolicy(totalMemBytes: number = totalmem()): AcpPoolPolicy {
  const tier = totalMemBytes <= 16 * GB ? 0 : totalMemBytes <= 32 * GB ? 1 : 2;
  return {
    maxWorkers: [1, 2, 3][tier]!,
    idleMs: 10 * 60_000,
    memoryCapMb: [1024, 1536, 2048][tier]!,
    maxCallsPerWorker: 200,
    // 12-25: on a computer at load 110 a healthy agent needed longer than 5 s to start (every ACP backend: the load is the computer's)
    startProbeMs: 20_000,
    sessionOpenMs: 30_000,
    answerMs: liveRelayPolicy().policy.turnTimeoutSec * 1000,
    cooldownMs: { auth_required: 5 * 60_000, quota: 60_000, handshake_hang: 60_000, not_installed: 5 * 60_000 },
    toolResultWaitMs: 10 * 60_000,
    toolCoalesceMs: 40,
    liveSessionsPerWorker: [1, 2, 3][tier]!,
    conversationsKept: 64,
    stopGraceMs: acpPoolStopGraceMs(),
    mcpListGraceMs: 2_000,
  };
}

/** What the pool needs from an ACP agent (AcpAgent satisfies it; tests may inject). */
export type PoolAgent = Pick<AcpAgent, 'start' | 'newSession' | 'selectSessionModel' | 'setSessionConfigOption' | 'getSessionModels' | 'prompt' | 'cancel' | 'stop' | 'closeSession' | 'getCapabilities' | 'whenExited'
  | 'resumeSession' | 'loadSession' | 'forkSession' | 'extRequest'>
  & { readonly alive: boolean; readonly pid: number | null };

export type PermissionHandler = (req: AcpPermissionApprovalRequest) => boolean;

interface Worker {
  n: number;
  agent: PoolAgent;
  busy: boolean;
  calls: number;
  /** This process finished a real call (a warm start alone does not count). */
  answered?: true;
  startedAt: number;
  lastUsedAt: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  spare?: { key: string; sessionId: string };
  prewarming?: Promise<void>;
  permission?: PermissionHandler;
  /** Conversation sessions kept open on this worker, oldest first. */
  live: string[];
}

/** A conversation a session holds, waiting for its next turn (ACP-LLM-PR2-SESSION). */
export interface Conversation {
  sessionId: string;
  /** Worker holding it open; null = closed (resume/load it, when the backend persists it). */
  worker: number | null;
  /** Tool set the session was opened with (`''` = none) — an open session's MCP servers cannot change. */
  toolsKey: string;
  /** Our MCP route the open session talks to (closed with the session). */
  route: BridgeRoute | null;
  /** `_meta` the session was opened with (resume/load pass it again). */
  meta: Record<string, unknown>;
  /** The model version it was opened with by name (profile.unlistedModel). */
  named?: string;
}

export interface PoolDeps {
  policy?: AcpPoolPolicy;
  createAgent?: (opts: AcpAgentOpts) => PoolAgent;
  /** Override process-tree RSS in MiB (null = unknown). */
  readRssMb?: (pid: number) => Promise<number | null>;
  /** One process-table snapshot with PID, parent PID and RSS in KiB; null when unavailable. */
  readRssSnapshot?: () => Promise<string | null>;
  now?: () => number;
  /** Session cwd — an empty private directory so no project instructions load. */
  cwd?: string;
  env?: Record<string, string>;
  /** Signal one exact pid (default `process.kill`) — the SIGKILL escalation after `stopGraceMs`. */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** Optional hook when 10+ failures share one reason within a minute. */
  onBurstAlarm?: (alarm: FailureBurstAlarm) => void;
}

// ACP-PARITY-WARM-POOL — every pool that ever started a worker, so the process exit hook can stop their children.
const livePools = new Set<AcpLlmPool>();
let exitHookInstalled = false;

/** Stop every pooled ACP child now (synchronous SIGTERM to each worker's own process). Returns how many were signalled.
 *  The `exit` hook cannot await, so this is the last-chance path; `dispose()` is the graceful one (SIGKILL after a grace). */
export function reapAcpLlmPoolsSync(): number {
  let n = 0;
  for (const pool of [...livePools]) n += pool.reapSync();
  return n;
}

function installExitReap(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    try {
      const n = reapAcpLlmPoolsSync();
      if (n > 0) debug.log('llm.acp', 'exit-reap', { workers: n });
    } catch { /* a dying process never throws from its exit hook */ }
  });
}

/** One read for the calls that end close together: `read` runs again only when the last one started longer than `ms` ago (a failed
 *  read is not kept). Every caller meanwhile gets the same promise. */
export function sharedRead<T>(read: () => Promise<T | null>, ms: number, now: () => number = Date.now): () => Promise<T | null> {
  let last: { at: number; value: Promise<T | null> } | null = null;
  return () => {
    if (last && now() - last.at < ms) return last.value;
    const mine = { at: now(), value: read() };
    last = mine;
    const drop = (): void => { if (last === mine) last = null; };
    void mine.value.then(v => { if (v === null) drop(); }, drop);
    return mine.value;
  };
}

// RELAY-READS-ONCE (12-25): the whole machine's process list was read at the end of every answer, about twice a second on HQ, and the
// worker stayed taken until it came back.
/** A worker that grew is seen at the next answer after `rss_read_shared_ms`. Read at the first use, not when the module loads. */
let sharedRss: (() => Promise<string | null>) | null = null;
const rssSnapshot = (): Promise<string | null> => (sharedRss ??= sharedRead(psRssSnapshot, poolMs('rss_read_shared_ms', 10_000)))();

function psRssSnapshot(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,ppid=,rss='], { timeout: 2_000 }, (error, stdout) => {
      resolve(error ? null : stdout);
    });
  });
}

function emptyCwd(): string {
  const dir = join(tmpdir(), 'elanous-acp-llm');
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* spawn reports a bad cwd */ }
  return dir;
}

// The owner of each opening step drops its worker on rejection, even if the peer never replies.
export async function openingStep<T>(signal: AbortSignal | undefined, step: () => Promise<T>): Promise<T> {
  if (!signal) return step();
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([step(), stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}

function withDeadline<T>(step: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([step, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout (${ms}ms)`)), ms);
  })]).finally(() => { if (timer) clearTimeout(timer); });
}

export interface Lease {
  readonly worker: number;
  readonly agent: PoolAgent;
  /** The process was already running when this call got it. */
  readonly warmProcess: boolean;
  /** Open the call's session (a pre-opened one when `key` matches and no MCP server is asked for). */
  openSession(meta: Record<string, unknown>, key: string, mcpServers?: AcpMcpServerEntry[]): Promise<{ sessionId: string; warmSession: boolean }>;
  /** The session is open on this lease's worker (kept from an earlier turn). Taking it removes it from the kept list. */
  takeLive(sessionId: string): boolean;
  setPermissionHandler(handler: PermissionHandler | undefined): void;
  /** Done: close the session (or keep it open for the conversation's next turn), pre-open the next one (healthy) or drop the process. */
  release(outcome: ReleaseOutcome): void;
}

export interface ReleaseOutcome {
  healthy: boolean;
  sessionId?: string;
  /** Keep `sessionId` open on the worker for the next turn instead of closing it. */
  keepSession?: boolean;
  nextMeta?: Record<string, unknown>;
  nextKey?: string;
}

export function acpWorkerEnv(overlay?: Record<string, string>) {
  return { ...(process.env as Record<string, string>), ...overlay };
}

export class AcpLlmPool {
  readonly profile: AcpLlmBackendProfile;
  readonly policy: AcpPoolPolicy;
  private readonly deps: PoolDeps;
  private readonly workers: Worker[] = [];
  private readonly waiters: Array<{ wake: () => void; signal?: AbortSignal }> = [];
  private cooldown: { until: number; error: AcpLlmError } | null = null;
  private seq = 0;
  readonly now: () => number;
  /** Folder in which the processes of this pool keep their conversations (profile.storeArgs) · undefined = the usual store of the person. */
  private ownStore: string | undefined;
  private readonly burstDetector = new FailureBurstDetector({
    windowMs: poolMs('failure_burst_window_ms', 60_000),
    threshold: poolMs('failure_burst_threshold', 10),
  });
  /** First raw `initialize` result seen from this backend (null until a worker started). */
  initialize: Record<string, unknown> | null = null;
  private readonly conversations = new Map<string, Conversation>();
  /** Model versions the sessions of this backend do not list and take by `_meta` (profile.unlistedModel). */
  readonly unlisted = new Set<string>();
  private disposed = false;
  private warming: Promise<boolean> | null = null;

  constructor(profile: AcpLlmBackendProfile, deps: PoolDeps = {}) {
    this.profile = profile;
    this.deps = deps;
    this.policy = deps.policy ?? defaultPoolPolicy();
    this.now = deps.now ?? Date.now;
  }

  /** From the first process on, this pool keeps its conversations in a store of its own. The first name stays: a conversation goes on in the store it began in. */
  keepStore(name: string): void {
    if (this.ownStore || this.seq || !this.profile.storeArgs) return;
    if (!/^[\w-]+$/u.test(name)) throw new Error(`not a store name: ${name}`);
    this.ownStore = name;
    debug.log('llm.acp', 'own-store', { backend: this.profile.id, name });
  }

  /** The error a call gets right now without trying (null = try). */
  coolingDown(): AcpLlmError | null {
    if (!this.cooldown) return null;
    if (this.now() >= this.cooldown.until) { this.cooldown = null; return null; }
    return this.cooldown.error;
  }

  /** Remember a route-away failure so the next calls fail fast. */
  coolDown(error: AcpLlmError): void {
    if (!error.routeAway) return;
    // One process that is slow to start says nothing about the backend while another one is alive and has answered
    // (12-25: 6 slow starts refused 389 calls within a minute each). The call itself still fails and goes elsewhere.
    if (error.kind === 'handshake_hang' && this.workers.some(w => w.answered && w.agent?.alive)) {
      debug.log('llm.acp', 'slow-start-alone', { backend: this.profile.id, ...this.stats() }, { level: 'warn' });
      return;
    }
    const base = this.policy.cooldownMs[error.kind as keyof AcpPoolPolicy['cooldownMs']] ?? 60_000;
    const reset = error.resetAt ? Date.parse(error.resetAt) : NaN;
    const until = Number.isFinite(reset) && reset > this.now() ? reset : this.now() + base;
    this.cooldown = { until, error };
    debug.log('llm.acp', 'cooldown', { backend: this.profile.id, kind: error.kind, until: new Date(until).toISOString() }, { level: 'warn' });
  }

  stats(): { workers: number; busy: number; waiting: number; spares: number; liveSessions: number; conversations: number; pids: number[] } {
    return {
      pids: this.workers.map((w) => w.agent?.pid).filter((pid): pid is number => typeof pid === 'number'),
      workers: this.workers.length,
      busy: this.workers.filter((w) => w.busy).length,
      waiting: this.waiters.length,
      spares: this.workers.filter((w) => w.spare).length,
      liveSessions: this.workers.reduce((n, w) => n + w.live.length, 0),
      conversations: this.conversations.size,
    };
  }

  /** Record a failed answer for burst detection; raises one alarm when 10+ share a reason within a minute. */
  recordFailureBurst(rawReason: string): FailureBurstAlarm | null {
    const alarm = this.burstDetector.record(this.profile.id, rawReason, this.now());
    if (!alarm) return null;
    debug.log('llm.acp', 'failure-burst-alarm', {
      backend: alarm.backend,
      reason: alarm.reason,
      count: alarm.count,
      windowMs: alarm.windowMs,
    }, { level: 'error' });
    if (this.deps.onBurstAlarm) {
      this.deps.onBurstAlarm(alarm);
    } else if (process.env.NODE_ENV !== 'test') {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const store = openMsgStore();
        try {
          store.post({
            from: 'RELAY',
            to: 'GUARDIAN',
            kind: 'request',
            intent: 'request',
            body: `ACP failure burst on ${alarm.backend}: ${alarm.count} failures in 60s — ${alarm.reason}`,
          });
        } finally {
          store.close();
        }
      } catch { /* alarm notification must never throw */ }
    }
    return alarm;
  }

  /** A worker for one call. `prefer` = the worker holding the conversation's open session, when it is free. */
  async lease(signal?: AbortSignal, prefer?: number | null, spawnReason: string = 'call'): Promise<Lease> {
    const waitStartedAt = this.now();
    for (;;) {
      if (signal?.aborted) throw new AcpLlmError({ kind: 'aborted', backend: this.profile.id, message: 'The request was cancelled.' });
      const idle = this.workers.find((w) => w.n === prefer && !w.busy && w.agent?.alive) ?? this.workers.find((w) => !w.busy && w.agent?.alive);
      if (idle) return this.take(idle, true);
      // A dead idle worker is replaced, not reused.
      const dead = this.workers.find((w) => !w.busy && !w.agent?.alive);
      if (dead) this.drop(dead, 'dead');
      if (this.workers.length < this.policy.maxWorkers) return this.take(await this.spawn(signal, dead ? 'replace-dead' : spawnReason, waitStartedAt), false);
      debug.log('llm.acp', 'pool-full', { backend: this.profile.id, max: this.policy.maxWorkers, waiting: this.waiters.length + 1 }, { level: 'warn' });
      await new Promise<void>((resolve, reject) => {
        const entry = { wake: resolve, ...(signal ? { signal } : {}) };
        this.waiters.push(entry);
        signal?.addEventListener('abort', () => {
          const i = this.waiters.indexOf(entry);
          if (i >= 0) this.waiters.splice(i, 1);
          reject(new AcpLlmError({ kind: 'aborted', backend: this.profile.id, message: 'The request was cancelled.' }));
        }, { once: true });
      });
    }
  }

  /** ACP-PARITY-WARM-POOL — start one worker ahead of the first call (spawn + initialize), then leave it idle.
   *  Never throws: a failure is logged and the first real call starts a worker the normal way. True = a worker is warm. */
  warm(): Promise<boolean> {
    if (this.warming) return this.warming;
    if (this.disposed || this.workers.length > 0 || this.coolingDown()) return Promise.resolve(this.workers.length > 0);
    const startedAt = this.now();
    this.warming = this.lease(undefined, undefined, 'warm')
      .then((lease) => {
        lease.release({ healthy: true });
        debug.log('llm.acp', 'pool-warm', { backend: this.profile.id, ok: true, ms: this.now() - startedAt, ...this.stats() });
        return true;
      })
      .catch((error) => {
        debug.log('llm.acp', 'pool-warm', { backend: this.profile.id, ok: false, ms: this.now() - startedAt, message: (error as Error)?.message ?? String(error) }, { level: 'warn' });
        return false;
      })
      .finally(() => { this.warming = null; });
    return this.warming;
  }

  private async spawn(signal?: AbortSignal, reason: string = 'call', waitStartedAt: number = this.now()): Promise<Worker> {
    if (this.disposed) throw new AcpLlmError({ kind: 'aborted', backend: this.profile.id, message: 'The ACP pool is shutting down.' });
    livePools.add(this);
    installExitReap();
    const n = ++this.seq;
    // Take the slot before the first await so concurrent callers queue instead of over-spawning.
    const nowMs = this.now();
    const worker: Worker = { n, agent: undefined as unknown as PoolAgent, busy: true, calls: 0, startedAt: nowMs, lastUsedAt: nowMs, live: [] };
    this.workers.push(worker);
    let spec: Awaited<ReturnType<AcpLlmPool['profile']['spec']>>;
    try {
      spec = await openingStep(signal, () => this.profile.spec());
      if (this.ownStore) spec = { ...spec, args: [...spec.args, ...this.profile.storeArgs!(this.ownStore)] };
    }
    catch (error) { this.drop(worker, 'spec-failed'); this.wakeOne(); throw classifyAcpLlmError(this.profile, error, 'handshake'); }
    const opts: AcpAgentOpts = {
      backendId: spec.id,
      backendSpec: spec,
      cwd: this.deps.cwd ?? emptyCwd(),
      // With a backendSpec the client takes `env` as the whole child env — inherit, then overlay (the client scrubs billing keys).
      env: acpWorkerEnv(this.deps.env),
      log: (message) => debug.log('llm.acp', 'agent-log', { backend: this.profile.id, worker: n, message: redactAcpReasonText(message) }),
      // No permission handler set = refuse (a plain LLM call never needs the vendor's tools).
      permissionApprover: async (req) => worker.permission?.(req) ?? false,
      // The raw initialize answer — capabilities are read from it, not assumed (vendor `_meta`, auth methods).
      onFrame: (direction, frame) => {
        if (direction !== 'incoming' || this.initialize) return;
        const result = (frame as { result?: Record<string, unknown> } | null)?.result;
        // A v2 answer is read in its v1 shape (vendor markers such as steering), the same view the client has.
        if (result && typeof result.protocolVersion === 'number') this.initialize = result.protocolVersion >= 2 ? v1InitializeResult(result) : result;
      },
    };
    // Disposed while the spec was read: never start a process nobody will stop.
    if (this.disposed) { this.drop(worker, 'dispose'); throw new AcpLlmError({ kind: 'aborted', backend: this.profile.id, message: 'The ACP pool is shutting down.' }); }
    worker.agent = this.deps.createAgent ? this.deps.createAgent(opts) : new AcpAgent(opts);
    const startedAt = this.now();
    try {
      await withDeadline(openingStep(signal, () => worker.agent.start()), this.policy.startProbeMs, 'ACP handshake');
    } catch (error) {
      this.drop(worker, `start-failed: ${redactAcpReasonText((error as Error)?.message ?? String(error)).slice(0, 120)}`);
      this.wakeOne();
      throw classifyAcpLlmError(this.profile, error, 'handshake', { timeoutMs: this.policy.startProbeMs });
    }
    // The client's view of initialize wins over the raw frame: a v1 peer is seen through the v2 shim
    // (steering supported, fork not), the same as a v2 peer (ACP-V1-PEER-V2-SHIM).
    const viewed = (worker.agent as { initializeResult?: Record<string, unknown> | null }).initializeResult;
    if (viewed) this.initialize = viewed;
    // Disposed during the handshake: dispose already reaped this worker; stop the process that came up after it.
    if (this.disposed) {
      if (this.workers.includes(worker)) this.drop(worker, 'dispose');
      else void this.reap(worker.agent, n);
      throw new AcpLlmError({ kind: 'aborted', backend: this.profile.id, message: 'The ACP pool is shutting down.' });
    }
    debug.log('llm.acp', 'worker-start', {
      backend: this.profile.id,
      worker: n,
      pid: worker.agent.pid,
      reason: redactAcpReasonText(reason),
      ms: this.now() - startedAt,
      waitMs: this.now() - waitStartedAt,
    });
    return worker;
  }

  private take(worker: Worker, warmProcess: boolean): Lease {
    worker.busy = true;
    if (worker.idleTimer) { clearTimeout(worker.idleTimer); delete worker.idleTimer; }
    const pool = this;
    return {
      worker: worker.n,
      agent: worker.agent,
      warmProcess,
      async openSession(meta, key, mcpServers = []) {
        if (worker.prewarming) await worker.prewarming;
        // A spare was opened without MCP servers: it serves only a call that needs none.
        if (!mcpServers.length) {
          const spare = worker.spare;
          delete worker.spare;
          if (spare && spare.key === key) return { sessionId: spare.sessionId, warmSession: true };
          if (spare) void worker.agent.closeSession(spare.sessionId);
        }
        try {
          const sessionId = await withDeadline(worker.agent.newSession(meta, mcpServers as never), pool.policy.sessionOpenMs, 'ACP handshake');
          return { sessionId, warmSession: false };
        } catch (error) {
          throw classifyAcpLlmError(pool.profile, error, 'handshake', { timeoutMs: pool.policy.sessionOpenMs });
        }
      },
      takeLive(sessionId) {
        const i = worker.live.indexOf(sessionId);
        if (i < 0) return false;
        worker.live.splice(i, 1);
        return true;
      },
      setPermissionHandler(handler) {
        if (handler) worker.permission = handler; else delete worker.permission;
      },
      release(outcome) { pool.release(worker, outcome); },
    };
  }

  private release(worker: Worker, outcome: ReleaseOutcome): void {
    delete worker.permission;
    worker.calls++;
    if (outcome.sessionId && outcome.healthy) worker.answered = true;
    worker.lastUsedAt = this.now();
    if (outcome.sessionId && worker.agent.alive) {
      if (outcome.keepSession && outcome.healthy) {
        worker.live.push(outcome.sessionId);
        // Over the per-worker budget: close the oldest kept session (its conversation can still be resumed).
        while (worker.live.length > this.policy.liveSessionsPerWorker) this.closeLive(worker, worker.live.shift()!);
      } else {
        void worker.agent.closeSession(outcome.sessionId);
        this.sessionGone(outcome.sessionId);
      }
    }
    if (!outcome.healthy || !worker.agent.alive) { this.drop(worker, outcome.healthy ? 'dead' : 'failed-call'); this.wakeOne(); return; }
    if (worker.calls >= this.policy.maxCallsPerWorker) { this.drop(worker, 'call-budget'); this.wakeOne(); return; }
    if (this.workers.length > this.policy.maxWorkers) { this.drop(worker, 'pool-size'); this.wakeOne(); return; }
    // Keep the slot reserved until the probe settles so a queued call cannot reuse an oversized worker.
    void this.checkReleasedWorker(worker, outcome);
  }

  private async checkReleasedWorker(worker: Worker, outcome: ReleaseOutcome): Promise<void> {
    const pid = worker.agent.pid;
    let mb: number | null = null;
    if (pid !== null) {
      try {
        if (this.deps.readRssMb) {
          mb = await this.deps.readRssMb(pid);
        } else {
          const snapshot = await (this.deps.readRssSnapshot ?? rssSnapshot)();
          const bytes = snapshot === null ? null : processTreeRssBytes(pid, snapshot);
          mb = bytes === null ? null : bytes / (1024 ** 2);
        }
      } catch { /* RSS unknown — keep a healthy worker */ }
    }
    if (!this.workers.includes(worker)) return;
    if (!worker.agent.alive) {
      this.drop(worker, 'dead');
    } else if (mb !== null && mb > this.policy.memoryCapMb) {
      debug.log('llm.acp', 'memory-cap', { backend: this.profile.id, worker: worker.n, rssMb: mb, capMb: this.policy.memoryCapMb }, { level: 'warn' });
      this.drop(worker, 'memory-cap');
    } else if (this.workers.length > this.policy.maxWorkers) {   // made smaller while the probe ran
      this.drop(worker, 'pool-size');
    } else {
      worker.busy = false;
      if (outcome.nextMeta && outcome.nextKey && !this.waiters.length) this.prewarm(worker, outcome.nextMeta, outcome.nextKey);
      worker.idleTimer = setTimeout(() => { if (!worker.busy) this.drop(worker, 'idle'); }, this.policy.idleMs);
      (worker.idleTimer as { unref?: () => void }).unref?.();
    }
    this.wakeOne();
  }

  private prewarm(worker: Worker, meta: Record<string, unknown>, key: string): void {
    worker.prewarming = withDeadline(worker.agent.newSession(meta), this.policy.sessionOpenMs, 'ACP prewarm')
      .then((sessionId) => { worker.spare = { key, sessionId }; })
      .catch((error) => { debug.log('llm.acp', 'prewarm-failed', { backend: this.profile.id, worker: worker.n, message: (error as Error).message }, { level: 'warn' }); })
      .finally(() => { delete worker.prewarming; });
  }

  private closeLive(worker: Worker, sessionId: string): void {
    void worker.agent.closeSession(sessionId);
    this.sessionGone(sessionId);
  }

  /** A session is no longer open: its conversation stays (resumable) but its MCP route closes. */
  private sessionGone(sessionId: string): void {
    for (const conv of this.conversations.values()) {
      if (conv.sessionId !== sessionId) continue;
      conv.worker = null;
      conv.route?.close('The session was closed.');
      conv.route = null;
    }
  }

  /** Remember that `key` (the conversation so far) is held by a session. */
  rememberConversation(key: string, conv: Conversation): void {
    this.conversations.delete(key);
    this.conversations.set(key, conv);
    while (this.conversations.size > this.policy.conversationsKept) {
      const [oldest, gone] = this.conversations.entries().next().value as [string, Conversation];
      this.conversations.delete(oldest);
      gone.route?.close('The conversation was forgotten.');
      const w = gone.worker === null ? undefined : this.workers.find((x) => x.n === gone.worker);
      if (w && !w.busy) { const i = w.live.indexOf(gone.sessionId); if (i >= 0) { w.live.splice(i, 1); void w.agent.closeSession(gone.sessionId); } }
    }
  }

  /** The conversation `key` continues, if a session holds it (taken: one continuation per state). */
  takeConversation(key: string): Conversation | null {
    const conv = this.conversations.get(key);
    if (!conv) return null;
    this.conversations.delete(key);
    return conv;
  }

  /** Is `sessionId` kept open on worker `n` (and that worker free)? */
  liveOn(n: number | null, sessionId: string): 'free' | 'busy' | 'no' {
    const w = n === null ? undefined : this.workers.find((x) => x.n === n);
    if (!w || !w.agent?.alive || !w.live.includes(sessionId)) return 'no';
    return w.busy ? 'busy' : 'free';
  }

  /** How many processes may run at once. Fewer = idle extra ones stop now, a busy one stops when its turn ends. */
  resize(maxWorkers: number): void {
    if (maxWorkers < 1 || maxWorkers === this.policy.maxWorkers) return;
    debug.log('llm.acp', 'pool-size', { backend: this.profile.id, from: this.policy.maxWorkers, to: maxWorkers });
    this.policy.maxWorkers = maxWorkers;
    for (const w of this.workers.filter((x) => !x.busy)) if (this.workers.length > maxWorkers) this.drop(w, 'pool-size');
    for (const w of this.waiters.splice(0)) w.wake();   // each looks again and queues again when there is still no room
  }

  private wakeOne(): void {
    const next = this.waiters.shift();
    next?.wake();
  }

  private drop(worker: Worker, reason: string): void {
    const i = this.workers.indexOf(worker);
    if (i >= 0) this.workers.splice(i, 1);
    for (const sid of worker.live.splice(0)) this.sessionGone(sid);
    if (worker.idleTimer) clearTimeout(worker.idleTimer);
    debug.log('llm.acp', 'worker-stop', {
      backend: this.profile.id,
      worker: worker.n,
      reason: redactAcpReasonText(reason),
      calls: worker.calls,
      waitMs: Math.max(0, this.now() - worker.lastUsedAt),
      uptimeMs: Math.max(0, this.now() - worker.startedAt),
    });
    if (worker.agent) this.reaping.add(this.reap(worker.agent, worker.n));
  }

  private readonly reaping = new Set<Promise<void>>();

  /** Stop one worker's process: SIGTERM through its own child handle, then SIGKILL its exact pid if it is still
   *  running after `stopGraceMs` (no pattern kill — only the pid this pool spawned). */
  private reap(agent: PoolAgent, n: number): Promise<void> {
    const pid = agent.pid;
    // Taken before stop(): stop() forgets the child, after which whenExited() resolves at once.
    const exited = pid === null ? Promise.resolve() : Promise.resolve(agent.whenExited()).then(() => 'exited' as const, () => 'exited' as const);
    const done = Promise.resolve()
      .then(() => agent.stop())
      .catch(() => { /* already gone */ })
      .then(async () => {
        if (pid === null) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const outcome = await Promise.race([exited, new Promise<'grace'>((r) => { timer = setTimeout(() => r('grace'), this.policy.stopGraceMs); (timer as { unref?: () => void }).unref?.(); })]);
        if (timer) clearTimeout(timer);
        if (outcome === 'exited') return;
        try {
          (this.deps.kill ?? ((p, s) => { process.kill(p, s); }))(pid, 'SIGKILL');
          debug.log('llm.acp', 'worker-kill', { backend: this.profile.id, worker: n, pid, graceMs: this.policy.stopGraceMs }, { level: 'warn' });
        } catch { /* exited between the check and the signal */ }
      });
    const tracked = done.finally(() => { this.reaping.delete(tracked); });
    return tracked;
  }

  /** Last-chance stop for the exit hook: SIGTERM every worker's process synchronously (no grace, no await). */
  reapSync(): number {
    let n = 0;
    for (const w of this.workers.splice(0)) {
      if (w.idleTimer) clearTimeout(w.idleTimer);
      debug.log('llm.acp', 'worker-stop', {
        backend: this.profile.id,
        worker: w.n,
        reason: 'exit-reap',
        calls: w.calls,
        waitMs: Math.max(0, this.now() - w.lastUsedAt),
        uptimeMs: Math.max(0, this.now() - w.startedAt),
      });
      if (!w.agent || w.agent.pid === null) continue;
      try { void Promise.resolve(w.agent.stop()).catch(() => { /* already gone */ }); n++; } catch { /* already gone */ }
    }
    livePools.delete(this);
    return n;
  }

  /** Stop every worker and wait until each process is gone (SIGKILL after the grace). Safe to call twice. */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const w of [...this.workers]) this.drop(w, 'dispose');
    for (const conv of this.conversations.values()) conv.route?.close('shutting down');
    this.conversations.clear();
    this.burstDetector.clear();
    // Waiters would otherwise sleep forever: wake them so their lease sees the disposed pool and fails.
    for (const w of this.waiters.splice(0)) w.wake();
    await Promise.all([...this.reaping]);
    livePools.delete(this);
  }
}
