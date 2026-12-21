// kit/host-readiness/live — GUARDIAN's readiness sweep (HOST-READINESS-GATE · graphs/triggers/host-readiness.yaml).
// Periodic graph: probe → apply eligible repairs → remeasure → registry row.
import { gatewayHost } from '../compute-grant/spot-hq.js';
import { queueWork } from '../compute-grant/spot-work.js';
import { brainProbe, usesRelay, repairs, type Apply } from './normalize.js';
import { readFileSync } from 'node:fs';
import { holderProbe, observeTabs } from './hand-tab.js';
import { resolve } from 'node:path';
import { terminateTree, TERMINATE_TREE_KILL_WAIT_MS } from '../../shell-primitive/terminate-tree.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { spawn, spawnSync } from 'node:child_process';
import { onboardKindOf, type OnboardDone } from '../onboard-done/index.js';
import { resourceKindOf } from './contract.js';
import type { HostFact } from '../resource-facts/types.js';
import { capabilityGaps, handoffGaps, loadGapPolicy, type CapabilityGap } from './gap-loop.js';
import { capabilityView, healMeasurements, measuredTags } from './capability.js';
import {
  hostKindOf, judgeReadiness, parseProbe, probeScript, readinessCurrent, readinessRowOf,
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

/** RESOURCE-READINESS-CONTRACT: what the role probes compare against — the HQ's installed elanous ⊕ the contract's patch lag. */
export interface RoleCtx { readonly hqVersion: string | null; readonly maxPatchLag: number }
export function liveRoleCtx(): RoleCtx {
  let maxPatchLag = 0; let hqVersion: string | null = null;
  try { maxPatchLag = (require('./contract.js') as typeof import('./contract.js')).loadReadinessContract().maxPatchLag; } catch { /* lag 0 = strictest */ }
  // the sweep runs from the HQ's installed package — its own package.json IS the HQ version (no child elanous spawn)
  try { const v = (JSON.parse(readFileSync(resolve(import.meta.dir, '../../../package.json'), 'utf8')) as { version?: unknown }).version; if (typeof v === 'string' && v) hqVersion = v; } catch { /* unmeasured */ }
  return { hqVersion, maxPatchLag };
}

export interface SweepDeps {
  readonly inboxRoot?: string;
  readonly apply?: Apply;
  /** role-probe context (HQ version · patch lag) · absent = role checks that need it stay unmeasured (held) */
  readonly role?: RoleCtx;
  readonly tabRoots?: { root: string; seatRoot: string };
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
  readonly capabilityGaps?: { before: CapabilityGap[]; after: CapabilityGap[] };
  readonly staleMissionScratchKiB?: number;
  readonly mirrorFailure?: 'expired' | 'revoked' | 'invalid';
  readonly brainCopyWatch?: boolean;
  readonly brainAuth?: 'ok' | 'missing';
  readonly actions?: string[];
  readonly diskPercent?: number;
  readonly host: string;
  readonly kind: 'relay' | 'permanent';
  readonly outcome: 'ready' | 'not-ready' | 'unreachable';
  readonly failed: readonly string[];
  /** every check id that passed (base ⊕ role) — the row a lane reads (RESOURCE-READINESS-CONTRACT) */
  readonly passed?: readonly string[];
  readonly checks: readonly CheckResult[];
  readonly why: string;
  /** when the probe STARTED (ISO) — the measurement time the health-transition rule compares (r1d · OP 12-19) */
  readonly repoLagH?: number;
  readonly measuredAt: string;
}
export interface SweepReport { readonly capabilityTagDrift?: number; readonly at: string; readonly measured: number; readonly results: readonly HostSweepResult[]; readonly written: number; readonly changed: readonly string[]; readonly writeFailed: readonly string[] }

const WORKER = new Set(['gate', 'test', 'test-shard', 'hand', 'review', 'browser', 'service']);
/** Pure: the hosts a sweep measures — active, non-HQ workers the liveness pulse does not call unreachable. */
export function sweepTargets(hosts: readonly HostFact[], policy?: ReadinessPolicy): HostFact[] {
  const target = (role: string) => WORKER.has(role) || !!policy?.roleChecks?.[role]?.length;
  return hosts.filter(h => !h.hq && (h.state ?? 'active') === 'active' && h.health !== 'unhealthy' && (h.roles.some(target)
    || h.tags?.some(t => t.startsWith('role:') && target(t.slice('role:'.length)))));
}

/** ssh's own transport failure (never a remote program's answer). */
const transport = (r: SshResult): boolean => r.status === null || r.status === 255;

/** One host: probe → judge (no ledger write here · transient mirror ref and worktree are cleaned up). */
export async function sweepHost(d: SweepDeps, h: HostFact): Promise<HostSweepResult> {
  const measuredAt = d.now().toISOString();
  const auth = (d.apply || usesRelay(h)) ? '\n' + brainProbe(h) : '';
  const script = probeScript(d.policy, h.tags) + auth + (d.tabRoots ? '\n' + holderProbe : '');
  const r = await d.ssh(h.host, script, d.policy.sweep.probeTimeoutS * 1000);
  if (d.tabRoots && !transport(r)) observeTabs(h.host, r.stdout, d.tabRoots.root, d.tabRoots.seatRoot);
  return judgeHost(d, h, measuredAt, r);
}

// The guardian pulse is synchronous. Share the periodic sweep's probe, verdict and row rules.
export function sweepHostSync(d: Pick<SweepDeps, 'policy' | 'done' | 'now' | 'tipEpoch' | 'role'>, h: HostFact, ssh = liveSshSync): HostSweepResult {
  const measuredAt = d.now().toISOString();
  return judgeHost(d, h, measuredAt, ssh(h.host, probeScript(d.policy, h.tags) + (usesRelay(h) ? '\n' + brainProbe(h) : ''), d.policy.sweep.probeTimeoutS * 1000));
}

const sshArgs = (host: string, script: string) => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, script];
const queueRecipe = (host: string, script: string, budget: number) => queueWork({
  host, kind: 'heal-recipe', repo: process.cwd(), budget, steps: [{ argv: ['bash', '-c', script] }],
});
function liveSshSync(host: string, script: string, timeout: number): SshResult {
  const startMs = Date.now();
  try {
    const result = queueRecipe(host, script, timeout)?.waitSync();
    if (result) return { status: result.rc, stdout: result.stdout.toString(), stderr: result.stderr.toString(), startMs, endMs: Date.now() };
  } catch { return { status: null, stdout: '', stderr: 'Gateway unavailable', startMs, endMs: Date.now() }; }
  const r = spawnSync('ssh', sshArgs(host, script), { timeout, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.error?.message ?? r.stderr ?? '', startMs, endMs: Date.now() };
}

function judgeHost(d: Pick<SweepDeps, 'policy' | 'done' | 'tipEpoch' | 'role'>, h: HostFact, measuredAt: string, r: SshResult): HostSweepResult {
  const kind = d.done ? onboardKindOf(h, d.done).kind : (usesRelay(h) ? 'relay' : 'permanent');
  if (transport(r)) return { host: h.host, kind, measuredAt, outcome: 'unreachable', failed: [], checks: [], why: `ssh ${r.status === null ? 'timeout' : 'rc=255'}: ${r.stderr.trim().split('\n').pop()?.slice(0, 160) ?? ''}` };
  const lines = parseProbe(r.stdout);
  const tagged = (role: 'gate' | 'hand') => (h.tags ? h.tags.includes('role:' + role) : h.roles.includes(role)) ? 'ok' : 'missing';
  lines.gate_role = tagged('gate');
  lines.impl_role = tagged('hand');
  lines.unheld = h.health === 'reserved' && h.registryHealth !== 'onboarding' ? 'held' : 'ok';
  lines.worker_identity = !h.hq && !h.tags?.includes('role:hq') && lines.remote_peer === 'ok' ? 'ok' : 'unverified';
  lines.relay_status = usesRelay(h) && lines.brain_auth === 'ok' ? 'ok' : 'missing';
  const epoch = Number(lines.epoch);
  const skewS = Number.isFinite(epoch) && lines.epoch ? Math.abs(epoch - (r.startMs + r.endMs) / 2000) : null;
  // READINESS-ROLE-LANE-NOT-VERDICT (12-21): role checks (role_checks · gh · codex · git identity) are measured and kept in `passed`, never
  // folded into the base verdict — a gap closes only that role's lanes (readinessBlocks), not pregate/tsc/test-run (12-21 08:56: every
  // gate spot with role:hand but no gh read «not-ready» and the land train had 0 hosts).
  const j = judgeReadiness(lines, d.policy, skewS, d.tipEpoch, d.role ?? { hqVersion: null, maxPatchLag: 0 });
  const status = lines.brain_mirror;
  const mirrorFailure = status === 'expired' || status === 'revoked' || status === 'invalid' ? status : undefined;
  const brainCopyWatch = lines.brain_copy === 'present' && !usesRelay(h) && (h.paid || status === 'ready' || !!mirrorFailure);
  const brainAuth = mirrorFailure ? 'missing' : lines.brain_auth;
  const kb = Number(lines.mission_scratch_kb);
  const overLimit = Number.isSafeInteger(kb) && kb > d.policy.scratchMaxMiB * 1024;
  return { host: h.host, kind, measuredAt, ...(overLimit && { staleMissionScratchKiB: kb }), ...(mirrorFailure && { mirrorFailure }), ...(brainCopyWatch && { brainCopyWatch }), ...(brainAuth === 'ok' || brainAuth === 'missing' ? { brainAuth } : {}), diskPercent: Number(lines.disk_percent), outcome: j.verdict, repoLagH: j.repoLagH, failed: j.failed, passed: brainAuth === 'ok' ? [...j.passed, 'brain_auth'] : j.passed, checks: j.checks, why: j.verdict === 'ready' ? 'all required checks passed' : `failed: ${j.failed.join(',')}` };
}

// Renew on the last scheduled probe at or before half-life. If the window is shorter
// than a sweep, every successful measurement must land. Never renew a transport failure.
export function rowFor(r: HostSweepResult, fact: Partial<HostFact> | undefined,
  policy: ReadinessPolicy): ReadinessRow | null {
  const at = r.measuredAt;
  if (r.outcome === 'unreachable') return null;
  const row: ReadinessRow = { verdict: r.outcome, at, ...(r.repoLagH !== undefined && { repoLagH: r.repoLagH }), failed: [...r.failed], ...(r.passed ? { passed: [...r.passed] } : {}), kind: r.kind, reason: r.why.slice(0, 300) };
  const prev = fact ? readinessCurrent(fact) : undefined;
  const kind = resourceKindOf(r.kind === 'relay', fact?.paid);
  const tierAge = policy.lifecycle?.get(kind)?.verdictMaxAgeS;
  const maxAgeS = tierAge === undefined ? undefined : Math.min(tierAge, ...(policy.capabilityAge?.values() ?? []));
  const ageMs = prev ? Date.parse(at) - Date.parse(prev.at) : Infinity;
  const halfMs = maxAgeS === undefined ? 0 : maxAgeS * 1000 / 2;
  if (prev && prev.repoLagH === row.repoLagH && prev.verdict === row.verdict && prev.failed.join(',') === row.failed.join(',') && (prev.passed ?? []).join(',') === (row.passed ?? []).join(',')
    && ageMs < halfMs && ageMs + (policy.sweepIntervalMs ?? 0) <= halfMs) return null;
  return row;
}

async function pool<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]!); } }));
  return out;
}

/** The sweep: every target probed and its verdict row written THE MOMENT that host finishes (r1d · OP 12-19) — a run cut by the
 *  graph's clock keeps every verdict already measured; a changed verdict · a void row · a due refresh writes, an unchanged one not. */
export async function sweepReadiness(d: SweepDeps): Promise<SweepReport> {
  // Stable partition preserves the guardian cursor within each wave. Already expired
  // rows cannot lose admission again, so leave them in the normal retry rotation.
  const now = d.now().getTime();
  const gapPolicy = loadGapPolicy(d.inboxRoot);
  const urgent: HostFact[] = []; const regular: HostFact[] = [];
  for (const h of sweepTargets(d.hosts, d.policy)) {
    const row = readinessCurrent(h);
    const life = d.policy.lifecycle?.get(hostKindOf(h, d.done));
    const remaining = row?.verdict === 'ready' && life ? Date.parse(row.at) + life.verdictMaxAgeS * 1000 - now : NaN;
    (remaining >= 0 && remaining <= (d.policy.sweepIntervalMs ?? 0) ? urgent : regular).push(h);
  }
  const targets = [...urgent, ...regular];
  let written = 0; const changed: string[] = []; const writeFailed: string[] = [];
  const results = await pool(targets, d.policy.sweep.concurrency, async h => {
    let r = await sweepHost(d, h);
    const measuredFact = (result: HostSweepResult): HostFact => {
      const row = rowFor(result, undefined, d.policy);
      return { ...h, readiness: row ?? undefined, capability: row ? healMeasurements(row, h.capability) : undefined };
    };
    const before = capabilityGaps(measuredFact(r), d.now().getTime(), gapPolicy);
    let verificationLost = false;
    if (d.apply) {
      const actions: string[] = [];
      for (const action of repairs(h, r, d.ssh === liveSsh && !!gatewayHost(h.host))) {
        let ok = false;
        try { ok = await d.apply(action, h, r.checks.filter(c => !c.ok).map(c => c.id)); }
        catch { /* Keep the other repair and the rest of the fleet running. */ }
        actions.push(action + (ok ? ':applied' : ':failed'));
      }
      if (actions.length) {
        const next = await sweepHost(d, h);
        verificationLost = next.outcome === 'unreachable';
        r = { ...(next.outcome === 'unreachable' ? r : next), actions };
        if (next.outcome === 'unreachable' || repairs(h, r).length || (actions.some(a => a.startsWith('brain-auth:')) && r.brainAuth !== 'ok')) actions.push('verification:failed');
      }
    }
    // A failed verification cannot reuse the pre-repair evidence as restored capability.
    const current = verificationLost
      ? { ...h, readiness: undefined, capability: undefined } : measuredFact(r);
    const after = capabilityGaps(current, d.now().getTime(), gapPolicy);
    r = { ...r, capabilityGaps: { before, after } };
    if (d.inboxRoot && (r.mirrorFailure || r.brainCopyWatch || r.staleMissionScratchKiB)) try {
      const { recordFailure } = await import('../failure-inbox/index.js');
      const report = { kind: 'host' as const, ref: h.host, by: 'WATCH' };
      if (r.staleMissionScratchKiB) recordFailure('Stale mission scratch exceeds policy. Verify ownership before cleanup.',
        { ...report, by: 'HEAL', evidence: `${r.staleMissionScratchKiB} KiB older than ${d.policy.scratchHours} h, limit ${d.policy.scratchMaxMiB} MiB` }, d.inboxRoot, now);
      if (r.mirrorFailure) recordFailure('Codex CLI mirror ' + r.mirrorFailure + '. Renew on the owner host.', report, d.inboxRoot, now);
      if (r.brainCopyWatch) recordFailure('WATCH: native Codex login present on worker. Verify lease before removing hand copy.', report, d.inboxRoot, now);
    } catch { writeFailed.push(r.host + ': failure inbox unavailable'); }
    const tags = [...h.tags ?? []].sort();
    const drift = h.tags && r.passed && JSON.stringify(tags) !== JSON.stringify(measuredTags(tags, r.passed));
    const verdict = rowFor(r, drift ? undefined : h, d.policy);
    const row = verdict && h.registryHealthRevision !== undefined
      ? { ...verdict, probeHealthRevision: h.registryHealthRevision } : verdict;
    // a failed write is this host's only (the others still land) · not counted as written → the next sweep writes it again
    if (row) { try { const n = d.writeRows([{ host: r.host, row }]); if (n > 0) { written += n; changed.push(r.host); } else writeFailed.push(`${r.host}: refused`); } catch (e) { writeFailed.push(`${r.host}: ${(e as Error).message.slice(0, 120)}`); } }
    if (d.inboxRoot) try {
      const restored = !row || changed.includes(r.host) ? capabilityView(current, d.now().getTime()).bundles : [];
      await handoffGaps(d.inboxRoot, h.host, after, restored, d.now().getTime());
    } catch { writeFailed.push(r.host + ': capability gap handoff unavailable'); }
    return r;
  });
  const capabilityTagDrift = results.filter((r, i) => {
    const tags = [...targets[i]?.tags ?? []].sort();
    return r.passed && !changed.includes(r.host) && JSON.stringify(tags) !== JSON.stringify(measuredTags(tags, r.passed));
  }).length;
  return { capabilityTagDrift, at: d.now().toISOString(), measured: results.filter(r => r.outcome !== 'unreachable').length, results, written, changed, writeFailed };
}

// ── live ports ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One ssh (BatchMode · the remote user's own shell runs the script, as the pregate does). Never throws. */
export const liveSsh: SshPort = (host, script, timeoutMs) => new Promise(res => {
  const startMs = Date.now();
  const failed = () => res({ status: null, stdout: '', stderr: 'Gateway unavailable', startMs, endMs: Date.now() });
  try {
    const job = queueRecipe(host, script, timeoutMs);
    if (job) {
      void job.wait().then(job.outcome).then(r => res({ status: r.rc, stdout: r.stdout.toString(),
        stderr: r.stderr.toString(), startMs, endMs: Date.now() })).catch(failed);
      return;
    }
  } catch { failed(); return; }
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
      const previous = readinessRowOf(a?.meta.readiness);
      if (previous && previous.probeHealthRevision === row.probeHealthRevision
        && Date.parse(previous.at) > Date.parse(row.at)) return [];
      // A periodic probe can straddle onboarding. Never replace a verdict from the new incarnation.
      if (row.probeHealthRevision !== undefined && a?.meta.registryHealthRevision !== undefined
        && row.probeHealthRevision !== a.meta.registryHealthRevision
        && previous?.probeHealthRevision === a.meta.registryHealthRevision) return [];
      const kind = (a?.kind ?? (row.kind === 'relay' ? 'vm' : 'host')) as 'host' | 'vm';
      const tags = Array.isArray(a?.meta.tags) ? a.meta.tags.filter((t): t is string => typeof t === 'string') : [];
      return { event: 'world-actor' as const, at: now.toISOString(), by: 'loop:heal/readiness',
        actor: { id: a?.id ?? `${kind}:${host}`, kind, mode: 'owner' as const, host, meta: { readiness: row, ...(row.passed && { tags: measuredTags(tags, row.passed), capability: healMeasurements(row, a?.meta.capability) }) } } };
    });
    n = out.length;
    return out;
  });
  return n;
}
