// SUBAGENT-SCALE-OUT — the overflow port the Agent tool (src/skills/tools/agent.ts) calls when a session's local fan-out
// ceiling is full. The decision is placeSubagent (src/worker/subagent-scale-out.ts) · the body is this port: the live port runs
// the SAME envelope as a child harness (`eln agent --json`, argv from worker-fleet.yaml child-harness.runtimes.eln) on a worker
// host the census names, over ssh. The parent never sees the body — the Agent tool completes the one registry task it
// registered for this launch, so exactly one <task-notification> arrives, addressed by task id.
// 세 얼굴: 관측 = debug lines agent.spawn/overflow-* ⊕ the session ledger (remote live · dispatched) ·
//          판단 근거 = subagent-scale-out.yaml ⊕ the census byHost ·
//          수복과 인계 = re-dispatch on an offline host · local fallback when no host is left · one failure line on a crash.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import {
  HostOfflineError, placeSubagent, type ChildResult, type OverflowHost, type OverflowTarget, type SubagentEnvelope,
  type SubagentScaleOutPolicy,
} from './subagent-scale-out.js';
import {
  appendRemoteUniverseLedger, captureLiveUniverse, liveMeshHosts, loadRemoteUniversePolicy, REMOTE_UNIVERSE_COMMAND, remoteUniverseLedgerPath,
  remoteUniverseScript, universeLines,
  type RemoteUniversePolicy, type UniverseCapture,
} from './remote-universe.js';
import type { HostProbe } from './fleet-pool-live.js';

export interface SubagentOverflowPort {
  /** Hosts a remote launch may go to now (free slots already net of this process's live remote children). */
  hosts(): Promise<readonly OverflowHost[]>;
  runRemote(env: SubagentEnvelope, host: string, target: OverflowTarget, signal?: AbortSignal): Promise<ChildResult>;
}

let bound: SubagentOverflowPort | null = null;
/** Bound once at session boot (TUI) — unbound (null) = no overflow, the launch waits on the local queue as before. */
export function bindSubagentOverflow(port: SubagentOverflowPort | null): void { bound = port; }
export function activeSubagentOverflow(): SubagentOverflowPort | null { return bound; }

// ---------- per-session remote ledger (same session key as the local slot ledger) ----------

export interface SessionRemoteLedger { remoteLive: number; remoteDispatched: number }
const ledgers = new WeakMap<object, SessionRemoteLedger>();
export function sessionRemoteLedger(session: object): SessionRemoteLedger {
  let l = ledgers.get(session);
  if (!l) { l = { remoteLive: 0, remoteDispatched: 0 }; ledgers.set(session, l); }
  return l;
}

// ---------- one remote launch with re-dispatch ----------

export type RemoteRunOutcome =
  | { readonly kind: 'result'; readonly result: ChildResult; readonly ranOn: string; readonly redispatches: number }
  | { readonly kind: 'no-host'; readonly tried: readonly string[]; readonly reason: string };

/** Run one launch on `first`; a HostOfflineError re-places it on the next host (never one already tried) up to
 *  overflow.max_redispatch. No host left → 'no-host' (the caller falls back to the local queue). Any other error is the
 *  child's own failure → one failed result naming the host. */
export async function runRemoteWithRedispatch(input: {
  readonly env: SubagentEnvelope;
  readonly first: { readonly host: string; readonly target: OverflowTarget };
  readonly policy: SubagentScaleOutPolicy;
  readonly hosts: () => Promise<readonly OverflowHost[]> | readonly OverflowHost[];
  readonly runRemote: (env: SubagentEnvelope, host: string, target: OverflowTarget) => Promise<ChildResult>;
  readonly onRedispatch?: (from: string, to: string | null) => void;
}): Promise<RemoteRunOutcome> {
  const tried: string[] = [];
  let at = input.first;
  let redispatches = 0;
  for (;;) {
    tried.push(at.host);
    try {
      return { kind: 'result', result: await input.runRemote(input.env, at.host, at.target), ranOn: at.host, redispatches };
    } catch (e) {
      if (!(e instanceof HostOfflineError))
        return { kind: 'result', result: { ok: false, output: `child crashed on ${at.host}: ${e instanceof Error ? e.message : String(e)}` }, ranOn: at.host, redispatches };
      if (redispatches >= input.policy.overflow.maxRedispatch)
        return { kind: 'result', result: { ok: false, output: `worker host ${at.host} went offline and re-dispatch is spent (${redispatches}/${input.policy.overflow.maxRedispatch})` }, ranOn: at.host, redispatches };
      const next = placeSubagent({ envelope: input.env, localLive: 0, localCeiling: 0, hosts: await input.hosts(), tried,
        remoteLive: 0, remoteDispatched: 0, policy: input.policy });
      input.onRedispatch?.(at.host, next.kind === 'remote' ? next.host : null);
      if (next.kind !== 'remote') return { kind: 'no-host', tried, reason: `worker host ${at.host} went offline · ${next.kind === 'queue' ? next.reason : 'no host'}` };
      redispatches++;
      at = { host: next.host, target: next.target };
    }
  }
}

// ---------- the live port: ssh → `eln agent --json` on a census host ----------

const shortHost = (h: string): string => h.trim().toLowerCase().split('.')[0] ?? '';
const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** Pure: the child argv for one envelope — a command child's own argv (a map-reduce shard that runs a program), or the
 *  child-harness argv with {goal} filled. */
export function childArgv(argv: readonly string[], env: SubagentEnvelope): string[] {
  const goal = `${env.description ? `${env.description}\n\n` : ''}${env.prompt}`;
  return [...(env.argv ?? argv.map((a) => a.replace('{goal}', goal)))];
}

/** Pure: the remote command for one envelope — child-harness argv with {goal} filled, run in a login shell. */
export function remoteChildHarnessCommand(argv: readonly string[], env: SubagentEnvelope): string {
  // the remote child is a subagent: ELANOUS_SUBAGENT_DEPTH=1 makes its own Agent tool refuse (no nested fan-out across hosts)
  return `bash -lc ${shq(`ELANOUS_SUBAGENT_DEPTH=1 ${childArgv(argv, env).map(shq).join(' ')}`)}`;
}

/** One ssh invocation: `command` runs on the host · `stdin` (a launcher script) is written to it when given. */
export type SshRun = (host: string, command: string, stdin: string | null, opts: { readonly timeoutMs: number; readonly signal?: AbortSignal }) =>
  Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>;

const liveSsh: SshRun = (host, command, stdin, opts) => new Promise((resolve, reject) => {
  const cap = 16 * 1024 * 1024;
  const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, command],
    { stdio: ['pipe', 'pipe', 'pipe'], ...(opts.signal ? { signal: opts.signal } : {}) });
  let out = '', err = '';
  child.stdout.on('data', (b: Buffer) => { if (out.length < cap) out += b.toString('utf8'); });
  child.stderr.on('data', (b: Buffer) => { if (err.length < cap) err += b.toString('utf8'); });
  const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
  child.on('error', (e) => { clearTimeout(timer); reject(e); });
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: out, stderr: err }); });
  child.stdin.on('error', () => { /* the host closed early — its exit code says why */ });
  child.stdin.end(stdin ?? '');
});

export interface LiveOverflowOptions {
  readonly timeoutMs: number;
  readonly cacheMs?: number;
  /** Fleet-pool room probe (UNIFIED-FLEET-POOL) — absent = ssh probe of the host. */
  readonly probe?: (host: string) => Promise<HostProbe | null>;
  /** Sim seams — absent = ssh · this process's universe · the census · debug log. */
  readonly ssh?: SshRun;
  readonly captureUniverse?: () => Promise<UniverseCapture | { readonly error: string }>;
  readonly universePolicy?: RemoteUniversePolicy;
  readonly hostNames?: () => Promise<string[]>;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

/** The live port. Hosts = the worker census byHost minus this host and the declared HQ · each host's free slots = the fleet pool's
 *  child-harness room on its own RAM/CPU (probed over ssh, first reading kept while our children run there — never counted twice)
 *  minus our live children there · cached for `cacheMs`. No per-host count (UNIFIED-FLEET-POOL). ssh exit 255 = the host is
 *  unreachable → HostOfflineError (re-dispatch).
 *  REMOTE-CHILD-TEST-UNIVERSE: the envelope's universe (else this process's) picks the body — prod = the host's installed eln
 *  (the command as before) · test/sim = the parent's tree in an isolated per-run state root (src/worker/remote-universe.ts
 *  launcher script on stdin). */
/** The guardian's preemptible child-harness hosts (fleet-pool.yaml preempt.join_file) minus the going-away ones. */
export async function preemptibleHosts(): Promise<string[]> {
  const { loadFleetPoolPolicy } = await import('./fleet-pool.js');
  const pol = loadFleetPoolPolicy();
  if (!pol.joinFile) return [];
  const { seatStateRoot } = await import('../seat/seat-identity.js');
  const { existsSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const file = join(seatStateRoot(), pol.joinFile);
  if (!existsSync(file)) return [];
  const { parse } = await import('yaml');
  const doc = parse(readFileSync(file, 'utf8')) as { join?: Array<{ kind?: string; host?: string }> } | null;
  const away = join(seatStateRoot(), pol.goingAwayDir);
  return (doc?.join ?? []).filter(r => r.kind === 'child-harness' && typeof r.host === 'string' && !existsSync(join(away, `${r.host}.json`))).map(r => r.host as string);
}

export function createLiveSubagentOverflow(opts: LiveOverflowOptions): SubagentOverflowPort {
  const liveOn: Record<string, number> = {};
  const facts = new Map<string, { at: number; probe: HostProbe | null }>();
  let cache: { at: number; names: string[] } | null = null;
  async function room(name: string): Promise<{ online: boolean; free: number }> {
    const { bodyRoom, loadFleetPoolPolicy } = await import('./fleet-pool.js');
    const held = liveOn[name] ?? 0;
    const known = facts.get(name);
    if (!known || (held === 0 && Date.now() - known.at > (opts.cacheMs ?? 60_000))) {
      const probe = opts.probe ?? (await import('./fleet-pool-live.js')).probeHost;
      facts.set(name, { at: Date.now(), probe: await probe(name) });
    }
    const f = facts.get(name)!.probe;
    if (!f) return { online: false, free: 0 };
    const fact = { id: `${name}/child-harness`, kind: 'child-harness' as const, host: name, universe: 'prod', online: true, ...f };
    const policy = loadFleetPoolPolicy();
    const cost = policy.bodies['child-harness'];
    return { online: true, free: bodyRoom(fact, { ramMb: held * cost.rssMb, cpu: held * cost.cpu, byBody: {} }, policy) };
  }
  async function names(): Promise<string[]> {
    if (opts.hostNames) return opts.hostNames();
    if (cache && Date.now() - cache.at < (opts.cacheMs ?? 60_000)) return cache.names;
    const here = shortHost(hostname());
    let hq: string | null = null;
    try { hq = (await import('../hq/declaration.js')).declaredHqHost(); } catch { /* no declaration */ }
    let byHost: Record<string, unknown> = {};
    try { byHost = (await (await import('./census.js')).liveWorkerCensus()).kpi.byHost; } catch { /* no census = no hosts */ }
    const keep = (h: string): boolean => Boolean(h) && h !== 'unknown' && h !== 'local' && h !== here && h !== (hq ? shortHost(hq) : '');
    let out = Object.keys(byHost).map(shortHost).filter(keep);
    // GUARDIAN-SPOT-WORKERS: the guardian's preemptible bodies (fleet-pool.yaml preempt.join_file) are hosts too — a busy home host
    // spills interruptible children there; a going-away host is left out (its running children are reclaimed by the pool).
    try { out = [...out, ...(await preemptibleHosts()).map(shortHost).filter(keep)]; } catch { /* no join file = census only */ }
    // REMOTE-CHILD-TEST-UNIVERSE: a census that names no remote host (a non-HQ host · a test universe whose own census is empty)
    // falls back to the worker mesh — this account's ssh aliases that answer the probe (a fleet checkout is there).
    if (out.length === 0) {
      const policy = opts.universePolicy ?? loadRemoteUniversePolicy();
      out = (await liveMeshHosts(policy)).map(shortHost).filter(keep);
    }
    cache = { at: Date.now(), names: [...new Set(out)].sort() };
    return cache.names;
  }
  const ssh = opts.ssh ?? liveSsh;
  // one durable row per test/sim remote child in the PARENT's own universe (<root>/subagents/remote-universe.jsonl) ⊕ a debug line
  const log = opts.log ?? ((event: string, data: Record<string, unknown>): void => {
    void import('../instance/resolve.js').then(({ effectiveInstanceRoot }) =>
      appendRemoteUniverseLedger(remoteUniverseLedgerPath(effectiveInstanceRoot()), { at: new Date().toISOString(), event, ...data },
        (opts.universePolicy ?? loadRemoteUniversePolicy()).ledgerMaxLines)).catch(() => { /* observation only */ });
    void import('../debug/log.js').then(({ debug }) => debug.log('agent.spawn', event, data)).catch(() => { /* observation only */ });
  });
  let captured: { at: number; value: UniverseCapture | { readonly error: string } } | null = null;
  async function parentUniverse(policy: RemoteUniversePolicy): Promise<UniverseCapture | { readonly error: string }> {
    if (captured && Date.now() - captured.at < policy.captureCacheS * 1000) return captured.value;
    const value = await (opts.captureUniverse ?? captureLiveUniverse)();
    captured = { at: Date.now(), value };
    return value;
  }
  return {
    async hosts() {
      return Promise.all((await names()).map(async (name) => {
        const r = await room(name);
        return { name, target: 'child-harness' as const, online: r.online, freeSlots: r.free };
      }));
    },
    async runRemote(env, host, _target, signal) {
      let argv: readonly string[] = [];
      if (!env.argv) {
        const { loadWorkerFleetPolicy } = await import('./fleet.js');
        argv = loadWorkerFleetPolicy().drivers['child-harness']?.runtimes?.eln ?? [];
        if (argv.length === 0) throw new Error('worker-fleet.yaml child-harness.runtimes.eln is missing');
      }
      const policy = opts.universePolicy ?? loadRemoteUniversePolicy();
      const cap = await parentUniverse(policy);
      if ('error' in cap) throw new Error(cap.error);
      const stamp = env.universe ?? cap.stamp;
      let command = remoteChildHarnessCommand(argv, env);
      let stdin: string | null = null;
      if (stamp.kind !== 'prod') {
        const patch = stamp.patchHash && stamp.patchHash === cap.stamp.patchHash ? cap.patch : null;
        if (stamp.patchHash && !patch) throw new Error(`remote-universe: the envelope names patch ${stamp.patchHash.slice(0, 12)} but this process holds no such patch`);
        command = REMOTE_UNIVERSE_COMMAND;
        stdin = remoteUniverseScript({ stamp, patch, argv: childArgv(argv, env), child: env.argv ? 'command' : 'agent',
          runTag: `${env.taskId}-${randomBytes(4).toString('hex')}`, policy });
      }
      const { parseChildHarnessTurn } = await import('./child-harness-continue.js');
      liveOn[host] = (liveOn[host] ?? 0) + 1;
      try {
        const r = await ssh(host, command, stdin, { timeoutMs: opts.timeoutMs, ...(signal ? { signal } : {}) });
        if (r.code === 255) throw new HostOfflineError(host);
        if (stamp.kind !== 'prod') {
          log('overflow-universe', { host, taskId: env.taskId, kind: stamp.kind, headSha: stamp.headSha, baseSha: stamp.baseSha,
            patchHash: stamp.patchHash, configDirId: stamp.configDirId, exit: r.code, lines: universeLines(r.stderr) });
        }
        const turn = parseChildHarnessTurn(r.stdout, r.code);
        if (r.code === 0) return { ok: true, output: turn.reply };
        throw new Error(`exit ${r.code ?? 'signal'} · ${(r.stderr.trim().split('\n').at(-1) ?? '').slice(0, 300)}`);
      } finally {
        liveOn[host] = Math.max(0, (liveOn[host] ?? 1) - 1);
      }
    },
  };
}

// ---------- KPI recorder (one per process · bound at TUI boot next to the port) ----------

/** Task id → the worker host a remote child runs on (set by the Agent tool's overflow, read by the KPI recorder). */
export const remoteTaskHosts = new Map<string, string>();

let kpiWatch: { dispose(): void } | null = null;
/** Append a start/end row per background subagent of this process to the KPI ledger (src/worker/subagent-kpi.ts). */
export async function watchSubagentKpi(): Promise<void> {
  if (kpiWatch) return;
  const { globalAgentRegistry } = await import('../agent/registry.js');
  const { appendSubagentKpi, subagentKpiPath } = await import('./subagent-kpi.js');
  const { loadSubagentScaleOutPolicy } = await import('./subagent-scale-out.js');
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  const path = subagentKpiPath(effectiveInstanceRoot());
  const max = loadSubagentScaleOutPolicy().kpiLedgerMaxLines;
  const session = (t: { parentSessionId?: string }): string => t.parentSessionId ?? `pid-${process.pid}`;
  const started = new Set<string>();
  const a = globalAgentRegistry.onTaskStart((t) => {
    if (!t.background || started.has(t.id)) return;
    started.add(t.id);
    appendSubagentKpi(path, { at: Date.now(), ev: 'start', session: session(t), taskId: t.id, where: remoteTaskHosts.get(t.id) ?? 'local' }, max);
  });
  const b = globalAgentRegistry.onTaskDone((t) => {
    if (!started.delete(t.id)) return;
    appendSubagentKpi(path, { at: Date.now(), ev: 'end', session: session(t), taskId: t.id, where: remoteTaskHosts.get(t.id) ?? 'local', ok: t.state === 'done' }, max);
    remoteTaskHosts.delete(t.id);
  });
  kpiWatch = { dispose: () => { a.dispose(); b.dispose(); } };
}
