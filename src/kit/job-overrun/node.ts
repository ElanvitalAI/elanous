// JOB-OVERRUN-REAPER — the cmd node of graphs/triggers/job-overrun-reaper.yaml (recipe job-overrun-node · one operation per node).
// observe (ps ⊕ registry per world-ledger host → findings · unmeasured hosts) → [decision rule] → reap (TERM → grace → KILL per
// overrun group) → verify (re-measure: the group is empty) → record (ledger rows · strikes → RUN-DOCTOR verdict rows ⊕ incident ·
// cell holds · «상한 미선언» red) → done. State between nodes: <stateRoot>/job-overrun/pass.json. No shadow mode.
import { mkdirSync, readFileSync } from 'node:fs';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { join } from 'node:path';
import type { Proc } from '../reap/index.js';
import { isZombie, passCounts, planOverruns, planSearchWatches, strikeVerdicts, type Finding, type HostSnapshot, type KillOutcome, type LedgerRow, type OverrunFinding, type OverrunPolicy, type SearchOverrunFinding, type Verdict } from './index.js';
import * as live from './live.js';

export interface OverrunIo {
  now(): number;
  policy(): OverrunPolicy;
  capMin(kind: string): number | null;
  hosts(): { readonly hosts: readonly live.ReaperHost[]; readonly error?: string };
  snapshot(h: live.ReaperHost): HostSnapshot;
  kill(h: live.ReaperHost, f: OverrunFinding): KillOutcome;
  killSearch?(h: live.ReaperHost, f: SearchOverrunFinding): KillOutcome;
  hasOutputReceiver?(h: live.ReaperHost, pid: number, procs: readonly Proc[]): boolean;
  raise(input: { key: string; owner: string; coordinator: string; detail: string; refs: string[] }): string;
  self(): ReadonlySet<number>;
}

export function liveOverrunIo(stateRoot: string): OverrunIo {
  let pol: OverrunPolicy | null = null;
  const policy = () => (pol ??= live.loadOverrunPolicy());
  let caps: ((kind: string) => number | null) | null = null;
  let hosts: ReturnType<typeof live.liveReaperHosts> | null = null;
  return {
    now: () => Date.now(),
    policy,
    capMin: (kind) => (caps ??= live.liveCapResolver(policy()))(kind),
    hosts: () => (hosts ??= live.liveReaperHosts(policy())),
    snapshot: (h) => live.liveSnapshot(h, stateRoot),
    kill: (h, f) => live.liveKill(h, f, policy()),
    killSearch: (h, f) => live.liveKillSearch(h, f, policy()),
    hasOutputReceiver: (h, pid) => live.liveHasOutputReceiver(h, pid),
    raise: (input) => live.liveRaise(stateRoot, policy().actor, input),
    self: () => new Set([process.pid, process.ppid]),
  };
}

interface KillRow { readonly finding: OverrunFinding | SearchOverrunFinding; readonly outcome: KillOutcome; readonly verified?: boolean }
/** One pass's state. `id` ⊕ `leaseUntil` = the pass that owns it (r1 m5): a second observe inside the lease answers «busy»;
 *  reap · verify · record act only on a pass that is not recorded yet (and say whose pass they read). */
interface Pass { readonly id: string; readonly at: string; readonly leaseUntil: string; readonly recordedAt?: string; readonly hostsError?: string;
  readonly hosts: readonly live.ReaperHost[]; readonly findings: Finding[]; readonly kills: KillRow[] }

const row = (by: string, at: string, f: Finding, extra: Partial<LedgerRow> = {}): LedgerRow => ({
  at, host: f.host, verdict: f.verdict, by,
  ...('job' in f ? { job: f.job, kind: f.kind, ...(f.cell ? { cell: f.cell } : {}) } : {}),
  ...('pid' in f ? { pid: f.pid, pgid: f.pgid } : {}),
  ...('ageMin' in f ? { ageMin: f.ageMin } : {}),
  ...('capMin' in f ? { capMin: f.capMin, limitMin: f.limitMin } : {}),
  ...('why' in f ? { why: f.why } : {}),
  ...extra,
});

export interface NodeContext { nodeInput: { operation: string }; input?: { vars?: { stateRoot?: string } }; outputs?: Record<string, Record<string, unknown> | undefined> }

/** One reaper step. Every op reads / writes pass.json under one lock (one pass at a time per state root). */
export function runOverrunNode(context: NodeContext, io?: OverrunIo): Record<string, unknown> {
  const root = context.input?.vars?.stateRoot ?? elanousStateRoot();
  const port = io ?? liveOverrunIo(root);
  const op = context.nodeInput.operation;
  const home = live.overrunHome(root);
  mkdirSync(home, { recursive: true });
  const release = acquireLockSync(join(home, '.lock'), { breakDeadHolder: true });
  try {
    const policy = port.policy();
    const nowMs = port.now();
    const at = new Date(nowMs).toISOString();
    const readPassFile = (): Pass | null => { try { return JSON.parse(readFileSync(live.passPath(root), 'utf8')) as Pass; } catch { return null; } };
    const readPass = (): Pass => {
      const pass = readPassFile();
      if (!pass || pass.recordedAt) throw new Error(`job overrun reaper: ${op} without an open pass (observe first · one pass at a time)`);
      // r1b should ①: a step acts only on the pass ITS run's observe opened — after a lease expiry another run may own pass.json
      const mine = context.outputs?.observe?.pass;
      if (typeof mine !== 'string' || mine !== pass.id) throw new Error(`job overrun reaper: ${op} of pass ${String(mine)} but pass.json holds ${pass.id} — not ours, nothing done`);
      return pass;
    };
    if (op === 'observe') {
      const open = readPassFile();
      if (open && !open.recordedAt && Date.parse(open.leaseUntil) > nowMs) return { outcome: 'busy', pass: open.id, lease_until: open.leaseUntil };
      const { hosts, error: hostsError } = port.hosts();
      const factor = new Map(hosts.map((h) => [h.host, h.factor] as const));
      const hostByName = new Map(hosts.map((h) => [h.host, h] as const));
      const snaps = hosts.map((h) => port.snapshot(h));
      const findings: Finding[] = planOverruns(snaps, (k) => port.capMin(k), (h) => factor.get(h) ?? policy.factorDefault, policy, nowMs, port.self());
      if (policy.searchWatch) {
        findings.push(...planSearchWatches(snaps, policy.searchWatch, port.self(), (host, pid, procs) => {
          const h = hostByName.get(host);
          return h && port.hasOutputReceiver ? port.hasOutputReceiver(h, pid, procs) : false;
        }));
      }
      const id = `${nowMs.toString(36)}-${process.pid}`;
      live.writeJsonAtomic(live.passPath(root), { id, at, leaseUntil: new Date(nowMs + policy.passLeaseMin * 60_000).toISOString(),
        ...(hostsError ? { hostsError } : {}), hosts, findings, kills: [] } satisfies Pass);
      // E2: an unreachable host is «측정 불가» for ttl — the desk takes it out of its room until a pass measures it again
      const until = new Date(nowMs + policy.unmeasuredTtlMin * 60_000).toISOString();
      const prior = live.readExpiring(live.unmeasuredPath(root));
      // r1b should ②: a pass that could not read the ledger measured this host only — it keeps every prior remote mark
      const next: live.Expiring = hostsError ? Object.fromEntries(Object.entries(prior).filter(([, v]) => Date.parse(v.until) > nowMs)) : {};
      for (const f of findings) if (f.verdict === 'unmeasurable') next[f.host] = { since: prior[f.host]?.since ?? at, until, why: f.why };
      live.writeJsonAtomic(live.unmeasuredPath(root), next);
      return { outcome: 'ok', pass: id, hosts: hosts.length, hosts_error: hostsError ? 1 : 0, ...passCounts(findings) };
    }
    if (op === 'reap') {
      const pass = readPass();
      const hostOf = (name: string) => pass.hosts.find((h) => h.host === name);
      const kills: KillRow[] = [];
      for (const f of pass.findings) {
        if (f.verdict === 'overrun') {
          const h = hostOf(f.host);
          kills.push({ finding: f, outcome: h ? port.kill(h, f) : { result: 'kill-failed', term: false, kill: false, left: null, why: 'host left the ledger' } });
        } else if (f.verdict === 'search-overrun') {
          const h = hostOf(f.host);
          const killFn = port.killSearch ?? ((host: live.ReaperHost, sf: SearchOverrunFinding) => live.liveKillSearch(host, sf, policy));
          kills.push({ finding: f, outcome: h ? killFn(h, f) : { result: 'kill-failed', term: false, kill: false, left: null, why: 'host left the ledger' } });
        }
      }
      live.writeJsonAtomic(live.passPath(root), { ...pass, kills } satisfies Pass);
      return { outcome: 'ok', pass: pass.id, reaped: kills.filter((k) => k.outcome.result === 'reaped').length, refused: kills.filter((k) => k.outcome.result === 'refused').length };
    }
    if (op === 'verify') {
      // re-measure: a reaped group must have no member left (the kill script's LEFT=0 is the host's word — this is ours)
      // r1 m4: a kill the reaper cannot re-measure (host left the ledger · unreachable now) is «unverified» — a failure, never a strike
      const pass = readPass();
      const hostOf = (name: string) => pass.hosts.find((h) => h.host === name);
      const snaps = new Map<string, HostSnapshot>();
      const unverified = (k: KillRow, why: string): KillRow => ({ ...k, verified: false, outcome: { ...k.outcome, result: 'unverified', why } });
      const kills = pass.kills.map((k): KillRow => {
        if (k.outcome.result !== 'reaped') return { ...k, verified: false };
        const h = hostOf(k.finding.host);
        if (!h) return unverified(k, 'host left the pass');
        const snap = snaps.get(h.host) ?? port.snapshot(h);
        snaps.set(h.host, snap);
        if (!snap.reachable) return unverified(k, `re-measure failed: ${snap.why}`);
        const f = k.finding;
        if (f.verdict === 'search-overrun') {
          const left = snap.procs.filter((p) => !isZombie(p) && p.pid === f.pid).length;
          return left === 0 ? { ...k, verified: true } : { ...k, verified: false, outcome: { ...k.outcome, result: 'kill-failed', left } };
        }
        if (f.verdict !== 'overrun') return { ...k, verified: false };
        const set = new Set(f.members);
        const left = snap.procs.filter((p) => !isZombie(p) && (f.group ? p.pgid === f.pgid : set.has(p.pid))).length;
        return left === 0 ? { ...k, verified: true } : { ...k, verified: false, outcome: { ...k.outcome, result: 'kill-failed', left } };
      });
      live.writeJsonAtomic(live.passPath(root), { ...pass, kills } satisfies Pass);
      const failed = kills.filter((k) => k.outcome.result === 'kill-failed' || k.outcome.result === 'unverified').length;
      return { outcome: failed ? 'fail' : 'ok', pass: pass.id, verified: kills.filter((k) => k.verified).length, kill_failed: failed };
    }
    if (op === 'record') {
      const pass = readPass();
      const by = policy.actor;
      const rows: LedgerRow[] = [];
      for (const f of pass.findings) if (f.verdict !== 'running' && f.verdict !== 'overrun' && f.verdict !== 'search-overrun') rows.push(row(by, at, f));
      // only a re-measured kill is «reaped» (and counts as a strike) — a kill verify did not confirm is written as unverified
      for (const k of pass.kills) {
        const verdict = k.outcome.result === 'reaped' && k.verified !== true ? 'unverified' : k.outcome.result;
        rows.push(row(by, at, k.finding, { verdict, ...(k.outcome.why ? { why: k.outcome.why } : {}) }));
      }
      if (pass.hostsError) rows.push({ at, host: '*', verdict: 'unmeasurable', why: pass.hostsError, by });
      live.appendLedger(root, rows);
      const hint = policy.searchWatch?.indexHint ?? 'Use docs/_index.md or git ls-files instead of scanning all of HQ.';
      // strikes → RUN-DOCTOR verdict rows (route: cell → BRD ⊕ desk hold · body → GUARDIAN · else RUN-DOCTOR)
      const verdicts: Verdict[] = strikeVerdicts(live.readLedger(root), live.readVerdicts(root), policy, nowMs);
      live.appendVerdicts(root, verdicts);
      const holds = live.readExpiring(live.holdsPath(root));
      const raised: string[] = [];
      for (const k of pass.kills) {
        if (k.finding.verdict === 'search-overrun' && k.outcome.result === 'reaped' && k.verified === true) {
          const owner = k.finding.seat ?? policy.owners.body;
          raised.push(port.raise({
            key: `job-overrun:search-reaped:${k.finding.host}:${k.finding.pid}`,
            owner,
            coordinator: policy.owners.verdict,
            detail: `Terminated orphaned HQ-wide search pid ${k.finding.pid} on ${k.finding.host} (${k.finding.ageSec}s · ${k.finding.why ?? 'overrun'}): ${k.finding.cmd}. ${hint}`,
            refs: [live.ledgerPath(root)],
          }));
        }
      }
      for (const f of pass.findings) {
        if (f.verdict === 'search-active') {
          const owner = f.seat ?? policy.owners.body;
          raised.push(port.raise({
            key: `job-overrun:search-active:${f.host}:${f.pid}`,
            owner,
            coordinator: policy.owners.verdict,
            detail: `HQ-wide search pid ${f.pid} on ${f.host} (${f.ageSec}s) has an active output receiver — kept alive (not killed): ${f.cmd}. ${hint}`,
            refs: [live.ledgerPath(root)],
          }));
        }
      }
      for (const v of verdicts) {
        if (v.cell) holds[v.cell] = { since: at, until: new Date(nowMs + policy.holdCellMin * 60_000).toISOString(), why: v.signature };
        raised.push(port.raise({ key: v.signature, owner: v.route, coordinator: policy.owners.verdict, detail: v.detail, refs: [live.verdictsPath(root)] }));
      }
      live.writeJsonAtomic(live.holdsPath(root), Object.fromEntries(Object.entries(holds).filter(([, h]) => Date.parse(h.until) > nowMs)));
      // E1: a job kind with no declared cap is red — one incident per kind to the actor (who owns the declaration)
      const noCap = [...new Set(pass.findings.filter((f): f is Extract<Finding, { verdict: 'no-cap' }> => f.verdict === 'no-cap').map((f) => f.kind))];
      for (const kind of noCap) raised.push(port.raise({ key: `job-overrun:no-cap:${kind}`, owner: policy.actor, coordinator: policy.owners.verdict,
        detail: `잡 종류 ${kind} 의 벽시계 상한 미선언 — job-kinds.yaml 또는 job-overrun-reaper.yaml kinds 에 선언 (무한 허용 0)`, refs: [live.ledgerPath(root)] }));
      // r1c m2: a job past its limit that does not lead its own group — reported to RUN-DOCTOR per kind, never signalled
      for (const kind of [...new Set(pass.findings.filter((f) => f.verdict === 'ungrouped').map((f) => (f as { kind: string }).kind))]) {
        const list = pass.findings.filter((f): f is Extract<Finding, { verdict: 'ungrouped' }> => f.verdict === 'ungrouped' && f.kind === kind);
        raised.push(port.raise({ key: `job-overrun:ungrouped:${kind}`, owner: policy.owners.verdict, coordinator: policy.owners.verdict,
          detail: `상한 초과 잡이 자기 프로세스 그룹을 이끌지 않아 정확한 수거 불가(신호 0) — ${kind} 를 독립 그룹으로 띄우도록 · ${list.map((f) => `${f.host}/${f.job} ${f.ageMin}m>${f.limitMin}m`).join(' · ')}`, refs: [live.ledgerPath(root)] }));
      }
      // r1 m1: a group that outlived its leader is reported, never signalled — the body's owner (GUARDIAN) gets one incident per host
      for (const host of [...new Set(pass.findings.filter((f) => f.verdict === 'orphaned').map((f) => f.host))]) {
        const list = pass.findings.filter((f): f is Extract<Finding, { verdict: 'orphaned' }> => f.verdict === 'orphaned' && f.host === host);
        raised.push(port.raise({ key: `job-overrun:orphaned:${host}`, owner: policy.owners.body, coordinator: policy.owners.verdict,
          detail: `리더 없는 잡 그룹 ${list.length} — 신원 증명 불가로 신호 0 · ${list.map((f) => `${f.kind}/${f.job} pgid ${f.pgid}`).join(' · ')}`, refs: [live.ledgerPath(root)] }));
      }
      // r1 m3: the world ledger itself unreadable = every remote host unmeasured — one incident to GUARDIAN (the host ledger's actor)
      if (pass.hostsError) raised.push(port.raise({ key: 'job-overrun:hosts-unreadable', owner: policy.owners.body, coordinator: policy.owners.verdict,
        detail: `잡 상한 감독이 세계 원장 호스트를 읽지 못함 — 이 호스트만 쟀다 (${pass.hostsError})`, refs: [live.ledgerPath(root)] }));
      const failed = pass.kills.filter((k) => k.outcome.result !== 'reaped' || k.verified !== true).filter((k) => k.outcome.result !== 'refused' && k.outcome.result !== 'gone').length;
      live.writeJsonAtomic(live.passPath(root), { ...pass, recordedAt: at } satisfies Pass);
      const summary = { at, pass: pass.id, hosts_error: pass.hostsError ? 1 : 0, ...passCounts(pass.findings), reaped: pass.kills.filter((k) => k.outcome.result === 'reaped' && k.verified === true).length, kill_failed: failed,
        verdicts: verdicts.map((v) => ({ signature: v.signature, route: v.route })), no_cap_kinds: noCap, raised };
      live.writeJsonAtomic(live.lastPassPath(root), summary);
      // «상한 미선언» is red through its incident (merged per kind) — the graph goes to autopsy only for a kill that did not end the group
      return { outcome: failed || pass.hostsError ? 'red' : 'ok', ...summary };
    }
    throw new Error(`job overrun reaper: unknown operation ${op}`);
  } finally { release(); }
}

if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!path) throw new Error('job overrun reaper requires graph context');
    console.log(JSON.stringify(runOverrunNode(JSON.parse(readFileSync(path, 'utf8')) as NodeContext)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
  process.exit();
}

// A recovery owns only this host's measurement. Never replace the fleet pass or run its kill phase.
export function remeasureHost(root: string, host: string, ledgerPath?: string, snapshot = live.liveSnapshot): string {
  const policy = live.loadOverrunPolicy();
  const home = live.overrunHome(root);
  mkdirSync(home, { recursive: true });
  const release = acquireLockSync(join(home, '.lock'), { breakDeadHolder: true });
  try {
    const { hosts, error } = live.liveReaperHosts(policy, Date.now(), ledgerPath);
    if (error) throw new Error(error);
    const target = hosts.find(h => h.host === host);
    if (!target) return 'outside reaper selector';
    const snap = snapshot(target, root);
    const path = live.unmeasuredPath(root);
    const marks = live.readExpiring(path);
    if (snap.reachable) delete marks[host];
    else {
      const now = Date.now();
      marks[host] = { since: marks[host]?.since ?? new Date(now).toISOString(),
        until: new Date(now + policy.unmeasuredTtlMin * 60_000).toISOString(), why: snap.why };
    }
    live.writeJsonAtomic(path, marks);
    return snap.reachable ? 'measured' : snap.why;
  } finally { release(); }
}
