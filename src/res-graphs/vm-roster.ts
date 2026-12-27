/**
 * CLOUD-VM-ROSTER (0.4.2 · 대표 12-01) — step bodies of the `vm-roster` graph (graphs/triggers/vm-roster.yaml).
 * Run through res-nodes.ts (`cmd:res-roster-*` recipes) — the RES command executor; machines are touched ONLY through
 * its actuator seam (`$ELANOUS_RES_ACTUATOR roster|map|signal|roster-stop …` · scripts/res/res-actuator.sh).
 * Every number and list comes from graphs/policies/vm-roster.yaml (no literal thresholds here).
 *
 *   collect  running cloud VMs (actuator `roster` = raw provider rows) ⊕ host table (actuator `map`) ⊕ work signal (actuator
 *            `signal` = ssh loadavg/nproc/ps) → {root}/vm-roster/snapshot.json · one cost sample per live VM
 *   judge    protected = skipped · not in the host table = warn only · no lease ⊕ no work for ownerless_min = stop ·
 *            no lease ⊕ work = warn (never stopped) · lease expired = stop · leased ⊕ no work for idle_min = stop ·
 *            exception = lease reason «keep:» with endsAt in the future → decisions.json · outcome stop | none
 *   stop     stage live: actuator `roster-stop` (cloud-vm.sh --apply · meter ledger · refuses PROTECT) + one guardian incident ·
 *            stage ≠ live: shadow receipt only. A protected host is refused here too (two layers).
 *   report   «클라우드 오늘 $N (VM별)» from the samples · near the approved daily cap = one notice, over it = one incident a day · last-report.json (graph goal)
 */
import { liveStepdownHold } from './od-stop-door.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { loadLeases, mintLeaseId, receipt, saveLeases, type Lease } from './burst.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export function vmRosterPolicyPath(repo = resolve(HERE, '..', '..')): string { return join(repo, 'graphs', 'policies', 'vm-roster.yaml'); }

export interface VmRosterPolicy {
  ownerlessMin: number; idleMin: number; sampleMin: number; unknownNoticeMin: number; unknownDecideMin: number;
  cpuBusyRatio: number; workProcesses: string[];
  cost: { warnAtRatio: number; warnSeverity: string }; protect: string[]; keepReasonPrefix: string;
  incident: { owner: string; coordinator: string; severity: string };
  /** VM-MANUAL-START-LEASED: a hand-started VM (no lease ⊕ work) is adopted under a TTL lease and judged by job processes */
  manualStart: { leaseTtlMin: number; renewBeforeMin: number; requester: string; reasonPrefix: string; jobProcesses: string[] };
}

function num(o: Record<string, unknown> | undefined, k: string, where: string): number {
  const v = o?.[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`vm-roster policy: ${where}.${k} must be a non-negative number`);
  return v;
}
function strList(v: unknown, where: string): string[] {
  if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x)) throw new Error(`vm-roster policy: ${where} must be a non-empty string list`);
  return v as string[];
}
function str(o: Record<string, unknown> | undefined, k: string, where: string): string {
  const v = o?.[k];
  if (typeof v !== 'string' || !v) throw new Error(`vm-roster policy: ${where}.${k} must be a non-empty string`);
  return v;
}
/** Strict loader — a missing or malformed field throws (the graph fails, it never runs on guessed numbers). */
export function parseVmRosterPolicy(raw: string): VmRosterPolicy {
  const d = parseYaml(raw) as Record<string, Record<string, unknown>> & { protect?: unknown; keep_reason_prefix?: unknown };
  if (!d || typeof d !== 'object') throw new Error('vm-roster policy: not a mapping');
  return {
    ownerlessMin: num(d.timing, 'ownerless_min', 'timing'), idleMin: num(d.timing, 'idle_min', 'timing'), sampleMin: num(d.timing, 'sample_min', 'timing'),
    unknownNoticeMin: num(d.timing, 'unknown_notice_min', 'timing'), unknownDecideMin: num(d.timing, 'unknown_decide_min', 'timing'),
    cpuBusyRatio: num(d.work_signal, 'cpu_busy_ratio', 'work_signal'), workProcesses: strList(d.work_signal?.processes, 'work_signal.processes'),
    cost: { warnAtRatio: num(d.cost, 'warn_at_ratio', 'cost'), warnSeverity: str(d.cost, 'warn_severity', 'cost') }, protect: strList(d.protect, 'protect'),
    keepReasonPrefix: str(d as Record<string, unknown>, 'keep_reason_prefix', 'root'),
    incident: { owner: str(d.incident, 'owner', 'incident'), coordinator: str(d.incident, 'coordinator', 'incident'), severity: str(d.incident, 'severity', 'incident') },
    manualStart: { leaseTtlMin: num(d.manual_start, 'lease_ttl_min', 'manual_start'), renewBeforeMin: num(d.manual_start, 'renew_before_min', 'manual_start'),
      requester: str(d.manual_start, 'requester', 'manual_start'), reasonPrefix: str(d.manual_start, 'reason_prefix', 'manual_start'),
      jobProcesses: strList(d.manual_start?.job_processes, 'manual_start.job_processes') },
  };
}
export function loadVmRosterPolicy(path = vmRosterPolicyPath()): VmRosterPolicy { return parseVmRosterPolicy(readFileSync(path, 'utf8')); }

export interface VmRow {
  guardianHost?: string;
  host: string; provider: string; name: string; status: string; type: string;
  inMap: boolean; protect: boolean; hourlyUsd: number; busy?: boolean | null; signal?: string;
  /** work by job processes or cpu only (resident daemons such as an els holder are not work) — VM-MANUAL-START-LEASED */
  jobBusy?: boolean | null;
  /** the cloud keep-off tag value on a running VM (res-actuator roster column 5) — reported as stale, never acted on */
  keepOff?: string | null;
}
/** A provider lookup failed; mapped hosts have unknown cloud state for this run. */
interface RosterProbeFailure {
  provider: string | null;
  affectedHosts: string[];
}
export interface Decision { host: string; act: 'stop' | 'warn' | 'wait' | 'none' | 'lease'; kind: string; why: string }
type HostState = { unownedSince?: string; idleSince?: string; /** ssh silent since · notices the incident ledger took (written by the stop node) */ unknownSince?: string; unknownTold?: number };

const UNKNOWN_NOTICES = ['unknown', 'unknown-decide'] as const;
export const LIVE_STATES = ['running', 'pending', 'staging', 'provisioning'] as const;
const isLive = (s: string) => (LIVE_STATES as readonly string[]).includes(s);
const minutes = (a: Date, b: Date) => (a.getTime() - b.getTime()) / 60_000;
const ts = (s?: string) => { if (!s) return null; const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d; };
export const kstDay = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(d);

/** Active lease per host (requested/active/draining · cloud only) — the one with the latest endsAt wins. */
export function leaseByHost(leases: readonly Lease[], now: Date): Map<string, Lease> {
  const by = new Map<string, Lease>();
  for (const l of leases) {
    if (l.local || !['active', 'draining', 'requested'].includes(l.state)) continue;
    const cur = by.get(l.host);
    if (!cur || (ts(l.endsAt) ?? now) > (ts(cur.endsAt) ?? now)) by.set(l.host, l);
  }
  return by;
}

/** Pure judgement — the roster rules (policy-driven). Mutates `state` (per-host clocks) and returns the decisions.
 *  `unread` = hosts whose cloud did not answer this time: not in `vms`, yet not gone — their clocks stay. */
export function judgeRoster(vms: readonly VmRow[], leases: readonly Lease[], state: Record<string, HostState>, pol: VmRosterPolicy, now: Date, unread: ReadonlySet<string> = new Set()): Decision[] {
  const L = leaseByHost(leases, now); const out: Decision[] = []; const live = new Set<string>();
  const protectedHost = (v: VmRow) => v.protect || pol.protect.includes(v.host) || pol.protect.includes(v.name);
  for (const v of vms) {
    if (!isLive(v.status) || protectedHost(v)) continue;
    const h = v.host; live.add(h); const hs = (state[h] ??= {});
    // The guardian started it and its own graph stops it. The host table lists none of those (12-22: eight serving workers, one incident each).
    if (!v.inMap && v.guardianHost) { out.push({ host: h, act: 'none', kind: 'guardian-worker', why: `started and tracked by the guardian as ${v.guardianHost}` }); continue; }
    if (!v.inMap) { out.push({ host: h, act: 'warn', kind: 'not-in-map', why: `표 밖 running VM (${v.provider} ${v.name} ${v.type}) — 자동 정지 대상 아님 · 수호자 확인` }); continue; }
    if (v.provider === 'azure') continue; // windows hosts: cost samples only (no ssh work signal)
    // a running VM under a keep-off tag: the tag is stale or the hold was broken — say so every window, decide nothing by it
    if (v.keepOff) out.push({ host: h, act: 'warn', kind: 'stale-keep-off', why: `running with cloud tag elanous-keep-off=${v.keepOff} — 낡은 태그(지우기) 또는 깨진 hold(끄기) · 사람이 정한다` });
    // busy null = ssh did not answer. That is not «no work»: no verdict, and the silent time is not counted as idle afterwards.
    if (v.busy === null) {
      const since = ts(hs.unknownSince) ?? now; hs.unknownSince = since.toISOString(); const age = minutes(now, since);
      const told = hs.unknownTold ?? 0;
      // one notice at a time, in order: a long gap between runs does not skip the first one, and one not taken by the ledger is due again
      const step = Math.min(told + 1, age >= pol.unknownDecideMin ? 2 : age >= pol.unknownNoticeMin ? 1 : 0);
      const due = step > told;
      out.push({ host: h, act: due ? 'warn' : 'none', kind: due ? UNKNOWN_NOTICES[step - 1]! : 'unknown-wait',
        why: `ssh 응답 없음 ${Math.round(age)}분(${v.signal ?? '-'}) — 일이 있는지 모름, 끄지 않음${age >= pol.unknownDecideMin ? ' · 사람 결정 필요: 그대로 둘지, 고칠지, 끌지' : ''}` });
      continue;
    }
    const silent = ts(hs.unknownSince);
    if (silent) {
      for (const k of ['unownedSince', 'idleSince'] as const) { const t = ts(hs[k]); if (t) hs[k] = new Date(t.getTime() + now.getTime() - silent.getTime()).toISOString(); }
      delete hs.unknownSince; delete hs.unknownTold;
    }
    const l = L.get(h);
    if (!l) {
      const first = ts(hs.unownedSince) ?? now; hs.unownedSince = first.toISOString(); const age = minutes(now, first);
      const due = age >= pol.ownerlessMin;
      // VM-MANUAL-START-LEASED: started by hand (cloud-vm.sh start · world host record) and working → a TTL lease now, never a warn forever
      if (v.busy === true) out.push({ host: h, act: 'lease', kind: 'manual-start', why: `임대 없음 ${Math.round(age)}분 · 일감 있음(${v.signal ?? '-'}) → 임대 ${pol.manualStart.leaseTtlMin}분 (유휴 ${pol.idleMin}분 = 정지)` });
      else out.push({ host: h, act: due ? 'stop' : 'wait', kind: 'ownerless', why: `임대 없음·일감 0 ${Math.round(age)}/${pol.ownerlessMin}분` });
      continue;
    }
    delete hs.unownedSince;
    const end = ts(l.endsAt);
    if (l.state !== 'requested' && end && end < now) { out.push({ host: h, act: 'stop', kind: 'lease-expired', why: `임대 만료 ${l.endsAt} (${l.requester} · ${String(l.reason).slice(0, 40)})` }); continue; }
    // a lease this graph wrote for a hand start: resident daemons are not work, and only real work renews it
    const manual = String(l.reason ?? '').startsWith(pol.manualStart.reasonPrefix);
    const working = manual ? v.jobBusy === true || (v.jobBusy == null && v.busy === true) : v.busy === true;
    if (working) {
      delete hs.idleSince;
      if (manual && end && minutes(end, now) <= pol.manualStart.renewBeforeMin) { out.push({ host: h, act: 'lease', kind: 'manual-renew', why: `일감 있음(${v.signal ?? '-'}) · 임대 ${l.id} ~${l.endsAt} → +${pol.manualStart.leaseTtlMin}분` }); continue; }
      out.push({ host: h, act: 'none', kind: 'busy', why: v.signal ?? '' }); continue;
    }
    if (String(l.reason ?? '').startsWith(pol.keepReasonPrefix) && end && end > now) { out.push({ host: h, act: 'none', kind: 'keep', why: `예외 keep ~${l.endsAt}` }); continue; }
    const first = ts(hs.idleSince) ?? now; hs.idleSince = first.toISOString(); const age = minutes(now, first);
    out.push({ host: h, act: age >= pol.idleMin ? 'stop' : 'wait', kind: 'idle', why: `일감 신호 0 ${Math.round(age)}/${pol.idleMin}분 (${v.signal ?? '-'})` });
  }
  for (const h of Object.keys(state)) if (!live.has(h) && !unread.has(h)) delete state[h];
  return out;
}

/** ssh work signal (actuator `signal` stdout: loadavg line · nproc · `uniq -c` of process names). null = unreadable. */
export function parseWorkSignal(stdout: string, pol: VmRosterPolicy): { busy: boolean; jobBusy: boolean; signal: string } | null {
  const L = stdout.split('\n');
  const l5 = Number(L[0]?.split(/\s+/)[1]); const n = Number(L[1]);
  if (!Number.isFinite(l5) || !Number.isFinite(n)) return null;
  const work: string[] = []; let jobs = 0;
  const named = (list: readonly string[], p: string) => list.some(w => p === w || p.startsWith(w));
  for (const ln of L.slice(2)) {
    const m = ln.trim().match(/^(\d+)\s+(.+)$/);
    if (m && named(pol.workProcesses, m[2].trim())) work.push(`${m[2].trim()}:${m[1]}`);
    if (m && named(pol.manualStart.jobProcesses, m[2].trim())) jobs += 1;
  }
  const cpu = l5 / Math.max(n, 1);
  return { busy: cpu > pol.cpuBusyRatio || work.length > 0, jobBusy: cpu > pol.cpuBusyRatio || jobs > 0,
    signal: `load5/cpu=${Math.round(cpu * 100)}% work=${work.sort().join(',') || 0}` };
}

/** Cost line from the samples of one KST day. */
export function costLine(samples: ReadonlyArray<{ ts: string; host: string; hourlyUsd: number }>, pol: VmRosterPolicy, day: string, capUsd: number): { total: number; line: string } {
  const per = new Map<string, { n: number; usd: number }>();
  for (const s of samples) {
    if (kstDay(new Date(s.ts)) !== day) continue;
    const p = per.get(s.host) ?? { n: 0, usd: 0 }; p.n += 1; p.usd += (s.hourlyUsd || 0) * pol.sampleMin / 60; per.set(s.host, p);
  }
  const total = [...per.values()].reduce((a, p) => a + p.usd, 0);
  const rows = [...per.entries()].sort((a, b) => b[1].usd - a[1].usd).map(([h, p]) => `${h} ${(p.n * pol.sampleMin / 60).toFixed(1)}h $${p.usd.toFixed(1)}`);
  return { total, line: `클라우드 오늘 $${total.toFixed(1)} (${rows.join(' · ') || '켜진 VM 0'}) · 한도 $${Math.round(capUsd)}` };
}

// ── graph nodes ─────────────────────────────────────────────────────────────────────────────────────────────────
type ActResult = { status: number | null; stdout: string; stderr: string };
export interface RosterDeps {
  /** OD-STOP-ONE-DOOR seam — absent = the live step-down ledger */
  stepdownHold?: (resRoot: string, host: string) => string | null;
  now: Date; live: boolean; root: string; seatState: string; leases: () => Lease[];
  actuate: (step: string, host: string, tag: string) => ActResult;
  incident: { raise(input: { key: string; owner: string; coordinator: string; severity: string; detail: string; by: string; refs: string[] }, now: Date): string; resolve?(key: string, why: string, now: Date): string } | null;
  /** The approved daily cap · absent = the live ledger value the spot launcher obeys (one number, read by both). */
  dailyCapUsd?: () => number;
  policy: VmRosterPolicy; shadow: (would: Record<string, unknown>) => Record<string, unknown> & { outcome: string };
}
type Out = Record<string, unknown> & { outcome: string };

const dir = (d: RosterDeps) => join(d.root, 'vm-roster');
function rj<T>(p: string, fb: T): T { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } }
function wj(p: string, v: unknown): void { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); }
function line(p: string, v: string): void { mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, `${v}\n`); }

function rateOf(seat: string, type: string, os: string): number {
  try {
    const r = readFileSync(join(seat, 'OP', 'cloud-rates.tsv'), 'utf8').split('\n').map(l => l.split('\t')).find(c => c[0] === 'vm' && c[1] === type && c[3] === os);
    const usd = Number(r?.[4]); return Number.isFinite(usd) ? usd : 0;
  } catch { return 0; }
}

export function rosterCollect(d: RosterDeps): Out {
  const map = d.actuate('map', '-', 'vm-roster');
  if (map.status !== 0) return { outcome: 'fail', why: `host table unreadable (exit ${map.status})` };
  const table = new Map<string, { provider: string; host: string; os: string; protect: boolean }>();
  for (const l of map.stdout.split('\n')) {
    if (!l.trim() || l.startsWith('#')) continue;
    const f = l.split('\t'); table.set(`${f[1]}\t${f[2]}`, { provider: f[1], host: f[0], os: f[5] ?? 'linux', protect: f[6] === 'PROTECT' });
  }
  const r = d.actuate('roster', '-', 'vm-roster');
  const failed = new Set<string>();
  // The fleet persists the same launch quote as cloud-meter. AWS Name is a tag,
  // not the instance identity. GCP uses the resource name as its instance ID.
  type Worker = Pick<import('./spot-workers').SpotWorker, 'host' | 'provider' | 'instanceId' | 'hourlyUsd' | 'endedAt'>;
  const fleet = rj<{ workers?: Worker[] }>(join(d.root, 'spot-workers', 'fleet.json'), {});
  const owned = new Map((fleet.workers ?? []).filter(w => w.instanceId && !w.endedAt).map(w => [w.provider + '/' + w.instanceId, w]));
  const vms: VmRow[] = [];
  for (const l of r.stdout.split('\n')) {
    if (!l.trim()) continue;
    const f = l.split('\t');
    if (f[0] === '#probe-failed') { failed.add(f[1] || '?'); continue; }
    const [provider, name, status, type, keepOffTag, instanceId] = f;
    const worker = owned.get(provider + '/' + (provider === 'gcp' ? name : instanceId));
    const t = table.get(`${provider}\t${name}`);
    const keepOff = keepOffTag && keepOffTag !== 'None' ? keepOffTag : null;
    vms.push({ host: t?.host ?? name, provider, name, status, type, inMap: Boolean(t), protect: Boolean(t?.protect),
      ...(worker ? { guardianHost: worker.host } : {}),
      // Whose machine it is does not depend on its price: a worker without a quote is priced from the rate table.
      hourlyUsd: worker && Number.isFinite(worker.hourlyUsd) && worker.hourlyUsd > 0 ? worker.hourlyUsd : rateOf(d.seatState, type, t?.os ?? (provider === 'azure' ? 'windows' : 'linux')), ...(keepOff ? { keepOff } : {}) });
  }
  const probeFailed = [...failed];
  const mapped = [...table.values()];
  const failures: RosterProbeFailure[] = probeFailed.map(provider => ({
    provider,
    affectedHosts: mapped.filter(row => row.provider === provider).map(row => row.host).sort(),
  }));
  // On an interrupted command, the stream can end before the actuator emits all failure markers.
  if (r.status === null || (r.status !== 0 && failed.size === 0)) {
    failures.push({ provider: null, affectedHosts: mapped.map(row => row.host).sort() });
  }
  const probeKey = (provider: string | null) => provider === null ? 'vm-roster-probe' : `vm-roster-probe:${provider}`;
  const probeIncidents = failures.map(failure => ({
    ...failure,
    outcome: d.live ? d.incident?.raise({
      key: probeKey(failure.provider), ...d.policy.incident, by: 'graph:vm-roster',
      detail: `Cloud VM lookup failed for ${failure.provider ?? 'the roster'} (actuator exit ${r.status ?? 'unavailable'}). `
        + `Mapped hosts with unknown state (${failure.affectedHosts.length}): ${failure.affectedHosts.join(', ') || 'none'}. `
        + 'Check provider access and the next roster sample.',
      refs: ['graphs/policies/vm-roster.yaml'],
    }, d.now) ?? 'no-incident-door' : 'not-live',
  }));
  if (r.status !== 0) return { outcome: 'fail', why: `Cloud roster lookup failed (exit ${r.status})`, probeFailed, probeIncidents };

  if (d.live && d.incident?.resolve) {
    for (const provider of new Set([...mapped, ...vms].map(row => row.provider))) {
      if (!failed.has(provider)) d.incident.resolve(probeKey(provider), 'Cloud VM lookup succeeded', d.now);
    }
    d.incident.resolve(probeKey(null), 'Cloud roster actuator completed', d.now);
  }
  // A failed provider can have emitted partial rows before its failure marker.
  const confirmed = vms.filter(vm => !failed.has(vm.provider));
  if (d.live && d.incident?.resolve) {
    for (const v of confirmed) if (v.guardianHost) d.incident.resolve(`vm-roster-warn:${v.host}:not-in-map`, `the guardian started it and tracks it as ${v.guardianHost}`, d.now);
  }
  for (const v of confirmed) {
    const prot = v.protect || d.policy.protect.includes(v.host) || d.policy.protect.includes(v.name);
    if (isLive(v.status) && !prot && v.inMap && v.provider !== 'azure') {
      const s = d.actuate('signal', v.host, 'vm-roster');
      const p = s.status === 0 ? parseWorkSignal(s.stdout, d.policy) : null;
      v.busy = p?.busy ?? null; v.jobBusy = p?.jobBusy ?? null; v.signal = p?.signal ?? `ssh-unreachable(exit ${s.status})`;
    }
    if ((isLive(v.status) || v.status === 'stopped(billing)') && !prot) line(join(dir(d), 'samples.jsonl'), JSON.stringify({ ts: d.now.toISOString(), host: v.host, type: v.type, guardianHost: v.guardianHost, hourlyUsd: v.hourlyUsd }));
  }
  wj(join(dir(d), 'snapshot.json'), { ts: d.now.toISOString(), vms: confirmed, probeFailed, probeIncidents });
  return { outcome: 'ok', running: confirmed.filter(v => isLive(v.status)).length, probeFailed, probeIncidents };
}

export function rosterJudge(d: RosterDeps): Out {
  const snap = rj<{ ts: string; vms: VmRow[]; probeIncidents?: Array<{ affectedHosts?: string[] }> } | null>(join(dir(d), 'snapshot.json'), null);
  if (!snap) return { outcome: 'fail', why: 'no snapshot' };
  const state = rj<Record<string, HostState>>(join(dir(d), 'watch-state.json'), {});
  const told = Object.keys(state).filter(h => state[h]!.unknownTold);
  const decisions = judgeRoster(snap.vms, d.leases(), state, d.policy, d.now, new Set((snap.probeIncidents ?? []).flatMap(p => p.affectedHosts ?? [])));
  // A notice is due to be closed until the ledger closed it. A host silent again keeps its open notice.
  const duePath = join(dir(d), 'unknown-close.json');
  const due = new Set([...rj<string[]>(duePath, []), ...told.filter(h => !state[h]?.unknownTold)]);
  if (due.size) {
    const close = d.live ? d.incident?.resolve?.bind(d.incident) : undefined;
    for (const h of due) if (!state[h]?.unknownSince && close && UNKNOWN_NOTICES.map(kind => close(`vm-roster-warn:${h}:${kind}`, 'the host answers again or is gone', d.now)).every(r => r !== 'refused')) due.delete(h);
    wj(duePath, [...due]);
  }
  wj(join(dir(d), 'watch-state.json'), state);
  wj(join(dir(d), 'decisions.json'), { ts: d.now.toISOString(), decisions });
  return { outcome: decisions.some(x => x.act === 'stop' || x.act === 'warn' || x.act === 'lease') ? 'stop' : 'none', n: decisions.length };
}

export function rosterStop(d: RosterDeps): Out {
  const D = rj<{ ts?: string; decisions: Decision[] }>(join(dir(d), 'decisions.json'), { decisions: [] });
  const age = D.ts ? minutes(d.now, new Date(D.ts)) : Infinity;
  if (age > d.policy.sampleMin * 2) return { outcome: 'fail', why: `decisions stale (${Math.round(age)} min) — not acting on an old verdict` };
  const results: Array<{ host: string; kind: string; result: string }> = [];
  const raise = (key: string, detail: string) => d.incident?.raise({ key, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator,
    severity: d.policy.incident.severity, detail, by: 'graph:vm-roster', refs: ['graphs/policies/vm-roster.yaml'] }, d.now) ?? 'no-incident-door';
  const actable = D.decisions.filter(x => x.act === 'stop' || x.act === 'warn' || x.act === 'lease');
  if (!d.live) return d.shadow({ decisions: actable });
  for (const x of actable) {
    if (x.act === 'lease') {
      const result = manualLease(d, x);
      line(join(dir(d), 'events.jsonl'), JSON.stringify({ ts: d.now.toISOString(), host: x.host, kind: x.kind, why: x.why, result }));
      if (x.kind === 'manual-start') raise(`vm-roster-warn:${x.host}:manual-start`, `[CLOUD-VM-ROSTER] ${x.host} 손으로 켜짐(임대 없음) → ${result} · 유휴 ${d.policy.idleMin}분이면 정지 · 앞으로는 eln res lease start/adopt 로 켠다`);
      results.push({ host: x.host, kind: x.kind, result }); continue;
    }
    if (x.act === 'warn') {
      const got = raise(`vm-roster-warn:${x.host}:${x.kind}`, `[CLOUD-VM-ROSTER] ${x.host} ${x.why}`); const taken = got !== 'refused' && got !== 'no-incident-door';
      const step = (UNKNOWN_NOTICES as readonly string[]).indexOf(x.kind) + 1;
      if (taken && step) {
        const p = join(dir(d), 'watch-state.json'); const state = rj<Record<string, HostState>>(p, {});
        if (state[x.host]?.unknownSince) { state[x.host]!.unknownTold = step; wj(p, state); }
      }
      results.push({ host: x.host, kind: x.kind, result: taken ? 'warned' : `not-delivered(${got})` }); continue;
    }
    if (d.policy.protect.includes(x.host)) { results.push({ host: x.host, kind: x.kind, result: 'refused-protect' }); continue; }
    // OD-STOP-ONE-DOOR: the guardian step-down is the stop door for the on-demand workers it keeps — say so, never stop
    const held = (d.stepdownHold ?? liveStepdownHold)(d.root, x.host);
    if (held) { raise(`vm-roster-held:${x.host}:${x.kind}`, `[CLOUD-VM-ROSTER] ${x.host} ${x.why} → not stopped: ${held}`); results.push({ host: x.host, kind: x.kind, result: 'held-by-stepdown' }); continue; }
    const r = d.actuate('roster-stop', x.host, `vm-roster:${x.kind}`);
    const result = r.status === 0 ? 'stopped' : `stop-failed(exit ${r.status}) ${(r.stderr || r.stdout).trim().slice(-120)}`;
    if (r.status === 0) closeManualLease(d, x.host);
    line(join(dir(d), 'BOARD.txt'), `${d.now.toISOString()} ☁️ 클라우드 자동 정지 ${x.host} — ${x.why} → ${result}`);
    raise(`vm-roster:${x.host}:${x.kind}`, `[CLOUD-VM-ROSTER 사건] ${x.host} ${x.kind}: ${x.why} → ${result} · 예외 = eln res lease adopt ${x.host} --ends-at <ISO> --reason "${d.policy.keepReasonPrefix} <사유>"`);
    line(join(dir(d), 'events.jsonl'), JSON.stringify({ ts: d.now.toISOString(), host: x.host, kind: x.kind, why: x.why, result }));
    results.push({ host: x.host, kind: x.kind, result });
  }
  return { outcome: results.some(r => r.result.startsWith('stop-failed')) ? 'fail' : 'ok', results };
}

/** VM-MANUAL-START-LEASED: write (manual-start) or extend (manual-renew) the TTL lease of a hand-started VM → its result word. */
function manualLease(d: RosterDeps, x: Decision): string {
  const m = d.policy.manualStart; const leases = loadLeases(d.root);
  const live = leases.find(l => l.host === x.host && !l.local && ['requested', 'active', 'draining'].includes(l.state));
  if (x.kind === 'manual-renew') {
    if (!live || !String(live.reason ?? '').startsWith(m.reasonPrefix)) return 'renew-skipped(no manual lease)';
    live.endsAt = new Date(Math.max(ts(live.endsAt)?.getTime() ?? d.now.getTime(), d.now.getTime()) + m.leaseTtlMin * 60_000).toISOString();
    live.ttlMin = Math.round(minutes(new Date(live.endsAt), new Date(live.startedAt ?? live.requestedAt)));
    saveLeases(d.root, leases);
    receipt(d.root, { kind: 'lease-renewed', lease: live.id, host: live.host, endsAt: live.endsAt, reason: x.why }, d.now);
    return `renewed ${live.id} ~${live.endsAt}`;
  }
  if (live) return `lease-exists ${live.id}`;
  const endsAt = new Date(d.now.getTime() + m.leaseTtlMin * 60_000).toISOString();
  const lease: Lease = { id: mintLeaseId(leases, 'L', x.host, d.now), host: x.host, ttlMin: m.leaseTtlMin, budgetUsd: null,
    reason: `${m.reasonPrefix} ${x.why}`, requester: m.requester, state: 'active', requestedAt: d.now.toISOString(), startedAt: d.now.toISOString(),
    endsAt, adopted: true };
  saveLeases(d.root, [...leases, lease]);
  receipt(d.root, { kind: 'lease-adopted', lease: lease.id, host: lease.host, endsAt, reason: lease.reason }, d.now);
  return `leased ${lease.id} ~${endsAt}`;
}

/** The VM of a manual-start lease is stopped → requester done (res-burst-lease drains the row; no live lease left behind). */
function closeManualLease(d: RosterDeps, host: string): void {
  const leases = loadLeases(d.root);
  const l = leases.find(x => x.host === host && x.state === 'active' && String(x.reason ?? '').startsWith(d.policy.manualStart.reasonPrefix));
  if (!l) return;
  l.requesterDone = true; saveLeases(d.root, leases);
  receipt(d.root, { kind: 'lease-stop-requested', lease: l.id, host, by: 'graph:vm-roster' }, d.now);
}

/** guardian-spot-workers.yaml#budget.stage_daily_cap_usd (0 = the day's share of the month's cap). Loaded here: spot-workers imports this file. */
export function approvedDailyCapUsd(stateRoot?: string): number {
  return (require('./spot-workers.js') as typeof import('./spot-workers.js')).loadSpotPolicy(undefined, stateRoot).budget.stageDailyCapUsd;
}

export function rosterReport(d: RosterDeps): Out {
  const day = kstDay(d.now);
  const samples = existsSync(join(dir(d), 'samples.jsonl'))
    ? readFileSync(join(dir(d), 'samples.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } })
    : [];
  const cap = (d.dailyCapUsd ?? approvedDailyCapUsd)();
  const { total, line: text } = costLine(samples, d.policy, day, cap);
  writeFileSync(join(dir(d), 'TODAY.txt'), `${text}\n`);
  let capIncident = 'none';
  const near = `vm-roster-cap-near:${day}`;
  // Keep every unresolved day, including reports written before capNotices existed.
  const previous = rj<{ capNotice?: string | null; capNotices?: string[] } | null>(join(dir(d), 'last-report.json'), null);
  let notices = [...new Set(previous?.capNotices ?? (previous?.capNotice ? [previous.capNotice] : []))];
  // Keep the legacy single-notice projection for existing report readers.
  let notice = previous?.capNotice ?? null;
  if (d.live && notice && notice !== near && d.incident?.resolve) notice = null;
  if (d.live && d.incident?.resolve) {
    for (const notice of notices) {
      if (notice !== near) d.incident.resolve(notice, 'that day is over', d.now);
    }
    notices = notices.filter(notice => notice === near);
  }
  if (total >= cap * d.policy.cost.warnAtRatio && total <= cap && d.live) {
    const raised = d.incident?.raise({ key: near, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.cost.warnSeverity,
      detail: `Cloud cost is near the approved daily cap · ${text}`, by: 'graph:vm-roster', refs: ['graphs/policies/vm-roster.yaml'] }, d.now);
    capIncident = raised ?? 'no-incident-door';
    if (raised !== undefined && !notices.includes(near)) notices.push(near);
    if (raised !== undefined && !notice) notice = near;
  }
  if (total > cap && d.live) {
    if (d.incident?.resolve) {
      d.incident.resolve(near, 'the cap itself is passed: its own incident is open', d.now);
      notices = notices.filter(notice => notice !== near);
      if (notice === near) notice = null;
    }
    capIncident = d.incident?.raise({ key: `vm-roster-cap:${day}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator,
      severity: d.policy.incident.severity, detail: `[CLOUD-VM-ROSTER 사건] 일 한도 초과 · ${text}`, by: 'graph:vm-roster', refs: ['graphs/policies/vm-roster.yaml'] }, d.now) ?? 'no-incident-door';
  }
  wj(join(dir(d), 'last-report.json'), { ts: d.now.toISOString(), line: text, capIncident, capNotice: notice, capNotices: notices });
  return { outcome: 'ok', line: text, capIncident };
}
