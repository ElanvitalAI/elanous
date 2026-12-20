// kit/host-readiness/live — GUARDIAN's readiness sweep (HOST-READINESS-GATE · graphs/triggers/host-readiness.yaml).
// probe (one ssh per host) → judge → the registry row's meta.readiness. Nothing on the host is changed here (fixing what it lacks =
// EDGE cell HOST-READINESS-AUTO-REPAIR). Every boundary is a port so the SimKit scene drives the same code.
import { resolve } from 'node:path';
import { terminateTree, TERMINATE_TREE_KILL_WAIT_MS } from '../../shell-primitive/terminate-tree.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { spawn, spawnSync } from 'node:child_process';
import { onboardKindOf, type OnboardDone } from '../onboard-done/index.js';
import type { HostFact } from '../resource-facts/types.js';
import {
  judgeReadiness, parseProbe, probeScript, readinessCurrent, readinessRowOf,
  type CheckResult, type ReadinessPolicy, type ReadinessRow,
} from './index.js';

export interface SshResult { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly startMs: number; readonly endMs: number }
export type SshPort = (host: string, script: string, timeoutMs: number) => Promise<SshResult>;

export function originTipEpoch(policy: ReadinessPolicy): number | null {
  try {
    const git = gitAt(resolve(import.meta.dir, '../../..'), { timeoutMs: policy.sweep.probeTimeoutS * 1000 });
    const r = git(['show', '-s', '--format=%ct', 'refs/remotes/origin/main']);
    const epoch = Number(r.stdout);
    if (r.status === 0 && Number.isSafeInteger(epoch) && epoch > 0) return epoch;
  } catch { /* report the unmeasured check */ }
  return null;
}

export interface SweepDeps {
  readonly tipEpoch?: number | null;
  readonly policy: ReadinessPolicy;
  readonly done: OnboardDone | null;
  readonly hosts: readonly HostFact[];
  readonly ssh: SshPort;
  readonly now: () => Date;
  /** append the readiness rows (world-actor meta.readiness) · returns how many were written */
  readonly writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => number;
}

export interface HostSweepResult {
  readonly host: string;
  readonly kind: 'relay' | 'permanent';
  readonly outcome: 'ready' | 'not-ready' | 'unreachable';
  readonly failed: readonly string[];
  readonly checks: readonly CheckResult[];
  readonly why: string;
  /** when the probe STARTED (ISO) — the measurement time the health-transition rule compares (r1d · OP 12-19) */
  readonly measuredAt: string;
}
export interface SweepReport { readonly at: string; readonly measured: number; readonly results: readonly HostSweepResult[]; readonly written: number; readonly changed: readonly string[]; readonly writeFailed: readonly string[] }

const WORKER = new Set(['gate', 'test', 'hand', 'review']);
/** Pure: the hosts a sweep measures — active, non-HQ workers the liveness pulse does not call unreachable. */
export function sweepTargets(hosts: readonly HostFact[]): HostFact[] {
  return hosts.filter(h => !h.hq && (h.state ?? 'active') === 'active' && h.health !== 'unhealthy' && (h.roles.some(r => WORKER.has(r))
    || h.tags?.some(t => t.startsWith('role:') && WORKER.has(t.slice('role:'.length)))));
}

/** ssh's own transport failure (never a remote program's answer). */
const transport = (r: SshResult): boolean => r.status === null || r.status === 255;

/** One host: probe → judge (no ledger write here · nothing on the host is changed). */
export async function sweepHost(d: SweepDeps, h: HostFact): Promise<HostSweepResult> {
  const measuredAt = d.now().toISOString();
  return judgeHost(d, h, measuredAt, await d.ssh(h.host, probeScript(d.policy), d.policy.sweep.probeTimeoutS * 1000));
}

// The guardian pulse is synchronous. Share the periodic sweep's probe, verdict and row rules.
export function sweepHostSync(d: Pick<SweepDeps, 'policy' | 'done' | 'now' | 'tipEpoch'>, h: HostFact, ssh = liveSshSync): HostSweepResult {
  const measuredAt = d.now().toISOString();
  return judgeHost(d, h, measuredAt, ssh(h.host, probeScript(d.policy), d.policy.sweep.probeTimeoutS * 1000));
}

const sshArgs = (host: string, script: string) => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, script];
function liveSshSync(host: string, script: string, timeout: number): SshResult {
  const startMs = Date.now();
  const r = spawnSync('ssh', sshArgs(host, script), { timeout, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.error?.message ?? r.stderr ?? '', startMs, endMs: Date.now() };
}

function judgeHost(d: Pick<SweepDeps, 'policy' | 'done' | 'tipEpoch'>, h: HostFact, measuredAt: string, r: SshResult): HostSweepResult {
  const kind = d.done ? onboardKindOf(h, d.done).kind : (h.preemptible === true ? 'relay' : 'permanent');
  if (transport(r)) return { host: h.host, kind, measuredAt, outcome: 'unreachable', failed: [], checks: [], why: `ssh ${r.status === null ? 'timeout' : 'rc=255'}: ${r.stderr.trim().split('\n').pop()?.slice(0, 160) ?? ''}` };
  const lines = parseProbe(r.stdout);
  const epoch = Number(lines.epoch);
  const skewS = Number.isFinite(epoch) && lines.epoch ? Math.abs(epoch - (r.startMs + r.endMs) / 2000) : null;
  const j = judgeReadiness(lines, d.policy, skewS, d.tipEpoch);
  return { host: h.host, kind, measuredAt, outcome: j.verdict, failed: j.failed, checks: j.checks, why: j.verdict === 'ready' ? 'all required checks passed' : `failed: ${j.failed.join(',')}` };
}

/** Pure: the row a result writes, or null when the host's CURRENT row already says the same (a fresh `at` every `refreshMin`).
 *  A row void under the health-transition rule (readinessCurrent) never suppresses a fresh one. */
export function rowFor(r: HostSweepResult, fact: Pick<HostFact, 'readiness' | 'registryHealthAt'> | undefined, at: string = r.measuredAt, refreshMin = 360): ReadinessRow | null {
  if (r.outcome === 'unreachable') return null;
  const row: ReadinessRow = { verdict: r.outcome, at, failed: [...r.failed], kind: r.kind, reason: r.why.slice(0, 300) };
  const prev = fact ? readinessCurrent(fact) : undefined;
  if (prev && prev.verdict === row.verdict && prev.failed.join(',') === row.failed.join(',')
    && Date.parse(at) - Date.parse(prev.at) < refreshMin * 60_000) return null;
  return row;
}

async function pool<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]!); } }));
  return out;
}

/** The sweep: every target probed and its verdict row written THE MOMENT that host finishes (r1d · OP 12-19) — a run cut by the
 *  graph's clock keeps every verdict already measured; a changed verdict · a void row · the 6-h refresh writes, an unchanged one not. */
export async function sweepReadiness(d: SweepDeps): Promise<SweepReport> {
  const targets = sweepTargets(d.hosts);
  let written = 0; const changed: string[] = []; const writeFailed: string[] = [];
  const results = await pool(targets, d.policy.sweep.concurrency, async h => {
    const r = await sweepHost(d, h);
    const verdict = rowFor(r, h);
    const row = verdict && h.registryHealthRevision !== undefined
      ? { ...verdict, probeHealthRevision: h.registryHealthRevision } : verdict;
    // a failed write is this host's only (the others still land) · not counted as written → the next sweep writes it again
    if (row) { try { const n = d.writeRows([{ host: r.host, row }]); if (n > 0) { written += n; changed.push(r.host); } else writeFailed.push(`${r.host}: refused`); } catch (e) { writeFailed.push(`${r.host}: ${(e as Error).message.slice(0, 120)}`); } }
    return r;
  });
  return { at: d.now().toISOString(), measured: results.filter(r => r.outcome !== 'unreachable').length, results, written, changed, writeFailed };
}

// ── live ports ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One ssh (BatchMode · the remote user's own shell runs the script, as the pregate does). Never throws. */
export const liveSsh: SshPort = (host, script, timeoutMs) => new Promise(res => {
  const startMs = Date.now();
  let stdout = ''; let stderr = ''; let done = false;
  // The recipe can be killed mid-wave. On Linux keep an independent group deadline
  // even if this process disappears before its own timer runs.
  const watchdog = process.platform === 'linux' && typeof Bun !== 'undefined' ? Bun.which('timeout') : null;
  const args = sshArgs(host, script);
  if (watchdog) args.unshift('--signal=KILL', String((timeoutMs + TERMINATE_TREE_KILL_WAIT_MS) / 1000), 'ssh');
  const child = spawn(watchdog ?? 'ssh', args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const t = setTimeout(async () => {
    if (done) return;
    done = true;
    const stopped = await terminateTree(child, { group: true, firstSignal: 'SIGKILL' });
    res({ status: null, stdout, stderr: `${stderr}\ntimeout ${timeoutMs} ms ${stopped.errors.join(' ')}`, startMs, endMs: Date.now() });
  }, timeoutMs);
  child.stdout.on('data', b => { stdout += String(b); });
  child.stderr.on('data', b => { stderr += String(b); });
  child.on('error', e => { if (!done) { done = true; clearTimeout(t); res({ status: null, stdout, stderr: e.message, startMs, endMs: Date.now() }); } });
  child.on('close', code => { if (!done) { done = true; clearTimeout(t); res({ status: code, stdout, stderr, startMs, endMs: Date.now() }); } });
});

/** The readiness rows onto the live world registry (owner rows · meta merge · one lock). */
export function liveWriteRows(rows: readonly { host: string; row: ReadinessRow }[], ledgerPath?: string, now = new Date()): number {
  const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const wr = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  const path = ledgerPath ?? r.resourceLedgerPath();
  let n = 0;
  r.recordWorldEventsWith(path, events => {
    const actors = wr.foldWorld(events, now).actors;
    const out = rows.flatMap(({ host, row }) => {
      const own = actors.filter(a => (a.kind === 'host' || a.kind === 'vm') && (a.host === host || a.id === `host:${host}` || a.id === `vm:${host}`));
      const a = own.find(x => x.kind === 'host') ?? own[0];
      // A periodic probe can straddle onboarding. Never replace a verdict from the new incarnation.
      if (row.probeHealthRevision !== undefined && a?.meta.registryHealthRevision !== undefined
        && row.probeHealthRevision !== a.meta.registryHealthRevision
        && readinessRowOf(a.meta.readiness)?.probeHealthRevision === a.meta.registryHealthRevision) return [];
      const kind = (a?.kind ?? (row.kind === 'relay' ? 'vm' : 'host')) as 'host' | 'vm';
      return { event: 'world-actor' as const, at: now.toISOString(), by: 'loop:guardian/readiness',
        actor: { id: a?.id ?? `${kind}:${host}`, kind, mode: 'owner' as const, host, meta: { readiness: row } } };
    });
    n = out.length;
    return out;
  });
  return n;
}
