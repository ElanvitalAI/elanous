// HOST-HEALTH-ONE-WRITER-GUARDIAN (대표 12-09 17:0x «머신의 정확한 상태가 수호자로 일원화가 안 됐다») — many observers, one writer.
//
// S: 12-09 a cloud VM went dark (tailnet offline · ssh :22 timeout). The gate desk saw 12 push-failed rc=128, the world sweep went stale,
//    the host-liveness trigger alarmed — and the registry kept it `ready` until a person ran `eln world host set <vm> --health down`.
// C: each observer kept its truth in its own sink (desk dispatch rows · sweep proof · trigger mail · lease meta.health), none of them
//    fed the one field every selector reads (registry health · `eln world host set` · GUARDIAN only), and nothing ever lifted a
//    `down` again when the host came back.
// Q: how does every observation reach the guardian's one write, both ways, without a host flapping or the HQ marking itself down?
// A: observers append `world-host-observation` rows (host · signal · ok · rc · source) to the lease ledger; each guardian tick folds
//    them with graphs/policies/host-liveness.yaml `observations:` — N consecutive transport failures → down · ssh ⊕ tailnet ok
//    (recover_consecutive_ok in a row) → ready — and writes the registry through writeHost(by GUARDIAN) · every transition leaves
//    a `world-host-cognition` row (the Rx) and is verified by re-reading the row. A host nobody observed within the silence window
//    is probed by the guardian itself (the stale world sweep no longer only alarms).
//
// 세 얼굴 — 관측: `world-host-observation` rows ⊕ `eln world host show <h>` (registryReason names the tick) · 판단 근거: the policy
//   block (window · streak · transport rc · common-failure hold · HQ never down) · 수복과 인계: down ⊕ ready are both the guardian's
//   own reversible writes; a transition whose verify fails is an incident row (`result: failed`) for the guardian's next pulse.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { appendRx, loadElanLedgerPolicy, rxPath, rxRow, sweepRxFile, type ElanLedgerPolicy, type RxRow } from '../elan-ledger/index.js';
import {
  HOST_OBSERVATION_SIGNALS, type HostObservationSignal, type WorldHostCognitionEvent, type WorldHostObservationEvent, type WorldLedgerEvent,
} from '../../resource-ledger/world-ledger-events.js';

const DEFAULT_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/host-liveness.yaml');

export interface HostObservationPolicy {
  /** observations older than this are not read */
  readonly windowMin: number;
  /** this many transport failures in a row (no ok in between) → down */
  readonly downAfterConsecutiveFail: number;
  /** signals whose failure means «the host cannot be reached» */
  readonly transportSignals: readonly HostObservationSignal[];
  /** a failed observation carrying an rc counts as transport only with one of these (git 128 · ssh 255) — no rc = counts */
  readonly transportRc: readonly number[];
  /** each of these signals must answer ok after the last failure, `recoverConsecutiveOk` times in a row, before ready */
  readonly recoverRequires: readonly HostObservationSignal[];
  readonly recoverConsecutiveOk: number;
  /** a down row is lifted only when its reason names one of these (a down set for disk / maintenance is not ours to lift) */
  readonly recoverReasonTokens: readonly string[];
  /** a candidate host with no observation for this long is probed by the guardian itself */
  readonly selfProbeWhenSilentMin: number;
  /** this share (or more) of observed hosts failing their newest transport observation = the HQ side is dark → hold every down */
  readonly commonFailureFraction: number;
  readonly commonFailureMinHosts: number;
  readonly downHealth: string;
  readonly readyHealth: string;
  /** registry health values a host may be downed from */
  readonly downFrom: readonly string[];
  readonly probeTimeoutSec: number;
  /** the pulse budget: at most this many self-probes per tick (down hosts first, then the longest-silent) */
  readonly selfProbeMaxPerTick: number;
}

const num = (v: unknown, f: string, min = 0): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`host-liveness observations.${f}: number ≥ ${min} required`);
  return v;
};
const list = (v: unknown, f: string): string[] => {
  if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'string' && x.trim())) throw new Error(`host-liveness observations.${f}: non-empty string list required`);
  return v.map(x => String(x).trim());
};
const signals = (v: unknown, f: string): HostObservationSignal[] => {
  const l = list(v, f);
  for (const s of l) if (!(HOST_OBSERVATION_SIGNALS as readonly string[]).includes(s)) throw new Error(`host-liveness observations.${f}: unknown signal «${s}»`);
  return l as HostObservationSignal[];
};

/** Fail-closed: the `observations:` block of graphs/policies/host-liveness.yaml. */
export function loadHostObservationPolicy(path = DEFAULT_POLICY_PATH): HostObservationPolicy {
  const doc = parseYaml(readFileSync(path, 'utf8')) as { observations?: Record<string, unknown> } | null;
  const o = doc?.observations;
  if (!o || typeof o !== 'object') throw new Error(`host-liveness policy ${path}: observations block missing`);
  const rc = o.transport_rc;
  if (!Array.isArray(rc) || !rc.every(n => Number.isSafeInteger(n))) throw new Error('host-liveness observations.transport_rc: integer list required');
  return {
    windowMin: num(o.window_min, 'window_min', 1),
    downAfterConsecutiveFail: num(o.down_after_consecutive_fail, 'down_after_consecutive_fail', 1),
    transportSignals: signals(o.transport_signals, 'transport_signals'),
    transportRc: rc as number[],
    recoverRequires: signals(o.recover_requires, 'recover_requires'),
    recoverConsecutiveOk: num(o.recover_consecutive_ok, 'recover_consecutive_ok', 1),
    recoverReasonTokens: list(o.recover_reason_tokens, 'recover_reason_tokens'),
    selfProbeWhenSilentMin: num(o.self_probe_when_silent_min, 'self_probe_when_silent_min', 1),
    commonFailureFraction: num(o.common_failure_fraction, 'common_failure_fraction', 0),
    commonFailureMinHosts: num(o.common_failure_min_hosts, 'common_failure_min_hosts', 1),
    downHealth: list([o.down_health], 'down_health')[0]!,
    readyHealth: list([o.ready_health], 'ready_health')[0]!,
    downFrom: list(o.down_from, 'down_from'),
    probeTimeoutSec: num(o.probe_timeout_sec, 'probe_timeout_sec', 1),
    selfProbeMaxPerTick: num(o.self_probe_max_per_tick, 'self_probe_max_per_tick', 1),
  };
}

/** The registry view of one candidate host (explicit registry health · its reason · HQ flag). */
export interface HostHealthRow {
  readonly host: string;
  readonly health: string | null;
  readonly reason: string | null;
  readonly hq: boolean;
}

export interface HostHealthTransition {
  readonly host: string;
  readonly from: string | null;
  readonly to: string;
  readonly reason: string;
  /** the observations that decided it (newest last) */
  readonly evidence: readonly string[];
}

export interface HostHealthJudgement {
  readonly transitions: HostHealthTransition[];
  /** hosts whose down was held and why (HQ · common failure) */
  readonly held: ReadonlyArray<{ host: string; why: string }>;
  readonly commonFailure: boolean;
}

/** Pure: is this observation a transport failure under the policy? */
export function isTransportFail(o: Pick<WorldHostObservationEvent, 'signal' | 'ok' | 'rc'>, p: HostObservationPolicy): boolean {
  if (o.ok || !p.transportSignals.includes(o.signal)) return false;
  return o.rc === undefined || o.rc === null || p.transportRc.includes(o.rc);
}

const brief = (o: WorldHostObservationEvent): string => `${o.at.slice(11, 19)}Z ${o.signal}${o.ok ? ' ok' : ` fail${o.rc !== undefined && o.rc !== null ? ` rc${o.rc}` : ''}`} (${o.source})`;

/** Pure: per host, the observations inside the window (oldest first). */
export function observationsByHost(events: readonly { event: string }[], p: HostObservationPolicy, now: Date): Map<string, WorldHostObservationEvent[]> {
  const from = now.getTime() - p.windowMin * 60_000;
  const out = new Map<string, WorldHostObservationEvent[]>();
  for (const e of events) {
    if (e.event !== 'world-host-observation') continue;
    const o = e as WorldHostObservationEvent;
    const t = Date.parse(o.at);
    if (!Number.isFinite(t) || t < from || t > now.getTime() + 60_000) continue;
    const l = out.get(o.host) ?? []; l.push(o); out.set(o.host, l);
  }
  for (const l of out.values()) l.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return out;
}

/** Pure: transport failures in a row at the tail (an ok transport observation resets · a tailnet ok is neutral — tailnet up while
 *  ssh is down is still a dark host). */
export function failStreak(obs: readonly WorldHostObservationEvent[], p: HostObservationPolicy): number {
  let n = 0;
  for (let i = obs.length - 1; i >= 0; i--) {
    const o = obs[i]!;
    if (isTransportFail(o, p)) { n++; continue; }
    if (o.ok && o.signal !== 'tailnet' && p.transportSignals.includes(o.signal)) break;
  }
  return n;
}

/** Pure: after the last transport failure, did every required signal answer ok `recoverConsecutiveOk` times? */
export function recovered(obs: readonly WorldHostObservationEvent[], p: HostObservationPolicy): boolean {
  let lastFail = -1;
  obs.forEach((o, i) => { if (isTransportFail(o, p)) lastFail = i; });
  const after = obs.slice(lastFail + 1);
  return p.recoverRequires.every(sig => after.filter(o => o.signal === sig && o.ok).length >= p.recoverConsecutiveOk);
}

/** Pure: one tick's verdicts. */
export function judgeHostHealth(rows: readonly HostHealthRow[], events: readonly { event: string }[], p: HostObservationPolicy, now: Date): HostHealthJudgement {
  const byHost = observationsByHost(events, p, now);
  // Common failure: most RECENTLY ALIVE hosts (an ok transport observation inside the window) fail their newest one at once — the
  // dark side is us (HQ network), not them. A host dead for the whole window (12-09 live: 73 of 80 «active» rows were long-gone
  // spots) is not evidence of an HQ outage and never holds the others.
  const isTx = (o: WorldHostObservationEvent) => p.transportSignals.includes(o.signal) && o.signal !== 'tailnet';
  const newest = [...byHost.entries()].filter(([, l]) => l.some(o => isTx(o) && o.ok))
    .map(([h, l]) => [h, [...l].reverse().find(isTx) ?? null] as const)
    .filter(([, o]) => o !== null);
  const failing = newest.filter(([, o]) => isTransportFail(o!, p)).length;
  const commonFailure = newest.length >= p.commonFailureMinHosts && failing / newest.length >= p.commonFailureFraction && failing >= 2;
  const transitions: HostHealthTransition[] = [];
  const held: Array<{ host: string; why: string }> = [];
  for (const r of rows) {
    const obs = byHost.get(r.host) ?? [];
    if (!obs.length) continue;
    const health = r.health ?? p.readyHealth;
    const streak = failStreak(obs, p);
    if (streak >= p.downAfterConsecutiveFail && p.downFrom.includes(health)) {
      const tail = obs.filter(o => isTransportFail(o, p)).slice(-p.downAfterConsecutiveFail).map(brief);
      if (r.hq) { held.push({ host: r.host, why: `HQ is never downed by observations (${streak} transport failures)` }); continue; }
      if (commonFailure) { held.push({ host: r.host, why: `common failure ${failing}/${newest.length} hosts — HQ-side outage, no host is downed` }); continue; }
      transitions.push({ host: r.host, from: r.health, to: p.downHealth, evidence: tail,
        reason: `host-health: ${streak} transport failures in a row within ${p.windowMin}m (${tail.join(' · ')}) — reversible: ssh ⊕ tailnet ok ×${p.recoverConsecutiveOk} → ${p.readyHealth}` });
      continue;
    }
    if (health === p.downHealth && streak === 0 && recovered(obs, p)) {
      const why = (r.reason ?? '').toLowerCase();
      if (!p.recoverReasonTokens.some(t => why.includes(t.toLowerCase()))) { held.push({ host: r.host, why: `down for another reason («${(r.reason ?? '').slice(0, 80)}») — not lifted by transport probes` }); continue; }
      const ev = obs.filter(o => o.ok && p.recoverRequires.includes(o.signal)).slice(-p.recoverRequires.length * p.recoverConsecutiveOk).map(brief);
      transitions.push({ host: r.host, from: r.health, to: p.readyHealth, evidence: ev,
        reason: `host-health: recovered — ${p.recoverRequires.join(' ⊕ ')} ok ×${p.recoverConsecutiveOk} after the last failure (${ev.join(' · ')})` });
    }
  }
  return { transitions, held, commonFailure };
}

/** Pure: the hosts the guardian probes itself this tick — every down row (recovery) ⊕ every candidate nobody observed lately. */
export function selfProbeTargets(rows: readonly HostHealthRow[], events: readonly { event: string }[], p: HostObservationPolicy, now: Date): string[] {
  const silentFrom = now.getTime() - p.selfProbeWhenSilentMin * 60_000;
  const lastAt = new Map<string, number>();
  for (const e of events) {
    if (e.event !== 'world-host-observation') continue;
    const o = e as WorldHostObservationEvent; const t = Date.parse(o.at);
    if (Number.isFinite(t) && t > (lastAt.get(o.host) ?? 0)) lastAt.set(o.host, t);
  }
  return rows.filter(r => !r.hq && (r.health === p.downHealth || (lastAt.get(r.host) ?? 0) < silentFrom))
    .sort((a, b) => Number(b.health === p.downHealth) - Number(a.health === p.downHealth) || (lastAt.get(a.host) ?? 0) - (lastAt.get(b.host) ?? 0) || a.host.localeCompare(b.host))
    .slice(0, p.selfProbeMaxPerTick).map(r => r.host);
}

/** One observation row (observers call this through `recordHostObservation`). */
export function hostObservation(o: { host: string; signal: HostObservationSignal; ok: boolean; source: string; rc?: number | null; detail?: string; at?: string; by?: string }): WorldHostObservationEvent {
  return { event: 'world-host-observation', at: o.at ?? new Date().toISOString(), by: o.by ?? o.source, host: o.host, signal: o.signal, ok: o.ok, source: o.source,
    ...(o.rc !== undefined && o.rc !== null ? { rc: o.rc } : {}), ...(o.detail ? { detail: o.detail.slice(0, 300) } : {}) };
}

/** Append observations to the lease ledger (validated · one lock). Never throws — an observer is never broken by its report. */
export function recordHostObservations(rows: readonly WorldHostObservationEvent[], path?: string): boolean {
  if (!rows.length) return true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    r.recordWorldEvents(rows as unknown as readonly WorldLedgerEvent[], path ?? r.resourceLedgerPath());
    return true;
  } catch { return false; }
}

/** Live probe: tailnet presence ⊕ one ssh `true` (BatchMode · ConnectTimeout). Two observations, source guardian:self-probe. */
export function selfProbe(host: string, p: HostObservationPolicy, now = new Date(), deps: { ssh?: typeof spawnSync; tailnet?: (h: string) => 'online' | 'offline' | 'unknown' } = {}): WorldHostObservationEvent[] {
  const at = now.toISOString(); const out: WorldHostObservationEvent[] = [];
  let tn: 'online' | 'offline' | 'unknown' = 'unknown';
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    tn = (deps.tailnet ?? (require('../resource-facts/availability.js') as typeof import('../resource-facts/availability.js')).liveTailnetPresence)(host);
  } catch { tn = 'unknown'; }
  if (tn !== 'unknown') out.push(hostObservation({ host, signal: 'tailnet', ok: tn === 'online', source: 'guardian:self-probe', by: 'GUARDIAN', at, detail: `tailnet ${tn}` }));
  const r = (deps.ssh ?? spawnSync)('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${Math.max(1, p.probeTimeoutSec - 2)}`, host, 'true'], { encoding: 'utf8', timeout: p.probeTimeoutSec * 1000 });
  const rc = typeof r.status === 'number' ? r.status : 255;
  out.push(hostObservation({ host, signal: 'ssh', ok: rc === 0, rc: rc === 0 ? null : rc, source: 'guardian:self-probe', by: 'GUARDIAN', at,
    ...(rc === 0 ? {} : { detail: String(r.stderr || r.error?.message || `rc ${rc}`).trim() }) }));
  return out;
}

export interface HostHealthTickDeps {
  readonly now: Date;
  readonly policy: HostObservationPolicy;
  /** the candidate hosts (active registry rows · retired hosts are never judged) */
  rows(): HostHealthRow[];
  events(): readonly { event: string }[];
  probe(host: string): WorldHostObservationEvent[];
  record(rows: readonly (WorldHostObservationEvent | WorldHostCognitionEvent)[]): void;
  /** the one write (writeHost by GUARDIAN) → the health the row reads afterwards (verify) */
  write(host: string, health: string, reason: string): string | null;
  /** ELAN-V2 RX-LEDGER: one kit/elan-ledger Rx per transition (verified when the row reads back · open on the guardian's next
   *  pulse when it does not, then OP → DIRECTOR) · absent = the cognition rows only */
  rx?: { readonly policy: ElanLedgerPolicy; append(rows: readonly RxRow[]): void };
}

export interface HostHealthTickReport {
  readonly at: string;
  readonly probed: string[];
  readonly applied: HostHealthTransition[];
  readonly failed: Array<HostHealthTransition & { after: string | null }>;
  readonly held: ReadonlyArray<{ host: string; why: string }>;
  readonly commonFailure: boolean;
}

/** One guardian tick: self-probe the silent ⊕ down hosts · judge · write · verify · leave one cognition row per transition. */
export function hostHealthTick(d: HostHealthTickDeps): HostHealthTickReport {
  const rows = d.rows();
  const before = d.events();
  const probed = selfProbeTargets(rows, before, d.policy, d.now);
  const fresh = probed.flatMap(h => d.probe(h));
  if (fresh.length) d.record(fresh);
  const j = judgeHostHealth(rows, [...before, ...fresh], d.policy, d.now);
  const applied: HostHealthTransition[] = []; const failed: Array<HostHealthTransition & { after: string | null }> = [];
  const rx: WorldHostCognitionEvent[] = [];
  for (const t of j.transitions) {
    let after: string | null = null;
    try { after = d.write(t.host, t.to, t.reason); } catch { after = null; }
    const ok = after === t.to;
    if (ok) applied.push(t); else failed.push({ ...t, after });
    rx.push({ event: 'world-host-cognition', at: d.now.toISOString(), by: 'GUARDIAN', host: t.host, changeKey: `host-health:${t.host}:${t.to}:${d.now.toISOString()}`,
      cognition: t.reason.slice(0, 1000), action: `eln world host set ${t.host} --health ${t.to} --by GUARDIAN (verify: row reads ${after ?? 'unreadable'})`, result: ok ? 'acted' : 'failed' });
  }
  if (rx.length) d.record(rx);
  if (d.rx && j.transitions.length) {
    const p = d.rx.policy; const failedHosts = new Set(failed.map(f => f.host));
    d.rx.append(j.transitions.map(t => {
      const r = rxRow({ id: `host-health:${t.host}:${t.to}:${d.now.toISOString()}`, elan: 'GUARDIAN', kpi: 'host_health', symptom: t.reason.slice(0, 1000), actor: 'GUARDIAN',
        door: 'world.host.set', due: new Date(d.now.getTime() + p.rx.handoffDueMin * 60_000).toISOString(), verify: `registry health of ${t.host} reads ${t.to}` }, d.now, p);
      return failedHosts.has(t.host) ? { ...r, why: 'the write did not read back — the next pulse retries, then the chain' } : { ...r, status: 'verified' as const, why: 'the registry row reads it back' };
    }));
  }
  return { at: d.now.toISOString(), probed, applied, failed, held: j.held, commonFailure: j.commonFailure };
}

/** The live tick: candidates = active registry hosts (resource facts) · health/reason from the world ledger · write = writeHost. */
export function liveHostHealthTick(now = new Date(), opts: { ledgerPath?: string; policyPath?: string; stateRoot?: string } = {}): HostHealthTickReport {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const wr = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  const hr = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
  const rf = require('../resource-facts/facts.js') as typeof import('../resource-facts/facts.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const path = opts.ledgerPath ?? rl.resourceLedgerPath();
  const policy = loadHostObservationPolicy(opts.policyPath);
  // ELAN-V2 RX-LEDGER: the guardian family of the path policy (elan/guardian/rx.jsonl) · swept each pulse (a failed write → OP → DIRECTOR)
  let rxFile: string | null = null; let rxPolicy: ElanLedgerPolicy | null = null;
  try {
    rxPolicy = loadElanLedgerPolicy();
    const stateRoot = opts.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
    rxFile = rxPath(stateRoot, 'guardian', {}, rxPolicy);
    sweepRxFile(rxFile, now, () => null, rxPolicy);
  } catch { rxFile = null; /* the cognition rows still carry the transition */ }
  const rowOf = (host: string) => { const actors = wr.foldWorld(rl.readResourceLedger(path), new Date()).actors; return hr.hostRowOf(actors, host); };
  return hostHealthTick({
    now, policy,
    rows: () => {
      const actors = wr.foldWorld(rl.readResourceLedger(path), now).actors;
      // GUARDIAN-OP-ANSWER-NOT-APPLIED: only registry rows are judged — a code-default seed host that was never registered cannot be
      // written (refused «not in the registry»), and judging it re-appended the same refusal every tick (12-11 ~680×/day).
      return rf.resourceFacts().hosts.filter(f => (f.state ?? 'active') === 'active' && hr.hostRowOf(actors, f.host)?.registered === true).map(f => {
        const row = hr.hostRowOf(actors, f.host);
        const reason = row ? actors.find(a => a.id === `host:${f.host}` || a.id === `vm:${f.host}`)?.meta.registryReason : null;
        return { host: f.host, health: row?.health ?? null, reason: typeof reason === 'string' ? reason : null, hq: f.hq };
      });
    },
    events: () => rl.readResourceLedger(path),
    probe: h => selfProbe(h, policy, now),
    record: r => { recordHostObservations(r as unknown as WorldHostObservationEvent[], path); },
    write: (host, health, reason) => {
      hr.writeHost({ op: 'set', host, by: 'GUARDIAN', reason, health }, { ledgerPath: path });
      return rowOf(host)?.health ?? null;
    },
    ...(rxFile && rxPolicy ? { rx: { policy: rxPolicy, append: (rows: readonly RxRow[]) => appendRx(rxFile, rows) } } : {}),
  });
}
