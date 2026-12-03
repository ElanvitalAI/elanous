// SUBAGENT-SCALE-OUT — the overflow port the Agent tool (src/skills/tools/agent.ts) calls when a session's local fan-out
// ceiling is full. The decision is placeSubagent (src/worker/subagent-scale-out.ts) · the body is this port: the live port runs
// the SAME envelope as a child harness (`eln agent --json`, argv from worker-fleet.yaml child-harness.runtimes.eln) on a worker
// host the census names, over ssh. The parent never sees the body — the Agent tool completes the one registry task it
// registered for this launch, so exactly one <task-notification> arrives, addressed by task id.
// 세 얼굴: 관측 = debug lines agent.spawn/overflow-* ⊕ the session ledger (remote live · dispatched) ·
//          판단 근거 = subagent-scale-out.yaml ⊕ the census byHost ·
//          수복과 인계 = re-dispatch on an offline host · local fallback when no host is left · one failure line on a crash.
import { execFile } from 'node:child_process';
import { hostname } from 'node:os';
import {
  HostOfflineError, placeSubagent, type ChildResult, type OverflowHost, type OverflowTarget, type SubagentEnvelope,
  type SubagentScaleOutPolicy,
} from './subagent-scale-out.js';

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

/** Pure: the remote command for one envelope — child-harness argv with {goal} filled, run in a login shell. */
export function remoteChildHarnessCommand(argv: readonly string[], env: SubagentEnvelope): string {
  const goal = `${env.description ? `${env.description}\n\n` : ''}${env.prompt}`;
  // a command child (a map-reduce shard that runs a program) carries its own argv; an agent child fills the child-harness argv
  const filled = env.argv ?? argv.map((a) => a.replace('{goal}', goal));
  // the remote child is a subagent: ELANOUS_SUBAGENT_DEPTH=1 makes its own Agent tool refuse (no nested fan-out across hosts)
  return `bash -lc ${shq(`ELANOUS_SUBAGENT_DEPTH=1 ${filled.map(shq).join(' ')}`)}`;
}

/** The live port. Hosts = the worker census byHost minus this host and the declared HQ (each with `per_host_slots` minus our
 *  live children there) · cached for `cacheMs`. ssh exit 255 = the host is unreachable → HostOfflineError (re-dispatch). */
export function createLiveSubagentOverflow(opts: { readonly perHostSlots: number; readonly timeoutMs: number; readonly cacheMs?: number }): SubagentOverflowPort {
  const liveOn: Record<string, number> = {};
  let cache: { at: number; names: string[] } | null = null;
  async function names(): Promise<string[]> {
    if (cache && Date.now() - cache.at < (opts.cacheMs ?? 60_000)) return cache.names;
    const here = shortHost(hostname());
    let hq: string | null = null;
    try { hq = (await import('../hq/declaration.js')).declaredHqHost(); } catch { /* no declaration */ }
    let byHost: Record<string, unknown> = {};
    try { byHost = (await (await import('./census.js')).liveWorkerCensus()).kpi.byHost; } catch { /* no census = no hosts */ }
    const out = Object.keys(byHost).map(shortHost).filter((h) => h && h !== 'unknown' && h !== here && h !== (hq ? shortHost(hq) : ''));
    cache = { at: Date.now(), names: [...new Set(out)].sort() };
    return cache.names;
  }
  return {
    async hosts() {
      return (await names()).map((name) => ({ name, target: 'child-harness' as const, online: true, freeSlots: Math.max(0, opts.perHostSlots - (liveOn[name] ?? 0)) }));
    },
    async runRemote(env, host, _target, signal) {
      const { loadWorkerFleetPolicy } = await import('./fleet.js');
      const argv = loadWorkerFleetPolicy().drivers['child-harness']?.runtimes?.eln;
      if (!argv || argv.length === 0) throw new Error('worker-fleet.yaml child-harness.runtimes.eln is missing');
      const { parseChildHarnessTurn } = await import('./child-harness-continue.js');
      liveOn[host] = (liveOn[host] ?? 0) + 1;
      try {
        return await new Promise<ChildResult>((resolve, reject) => {
          execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, remoteChildHarnessCommand(argv, env)],
            { timeout: opts.timeoutMs, maxBuffer: 16 * 1024 * 1024, ...(signal ? { signal } : {}) }, (err, stdout, stderr) => {
              const code = err && typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : err ? null : 0;
              if (code === 255) { reject(new HostOfflineError(host)); return; }
              const turn = parseChildHarnessTurn(String(stdout), code);
              if (code === 0) resolve({ ok: true, output: turn.reply });
              else reject(new Error(`exit ${code ?? 'signal'} · ${(String(stderr).trim().split('\n').at(-1) ?? '').slice(0, 300)}`));
            });
        });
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
