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
import { WORKER_ROLES } from '../resource-facts/route.js';
import { reconcileHostLifecycle, reflexLeaseHold } from '../../res-graphs/host-ledger-lifecycle.js';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { appendRx, appendRxOnce, fileProbe, loadElanLedgerPolicy, rxPath, rxRow, sweepRxFile, type ElanLedgerPolicy, type RxRow } from '../elan-ledger/index.js';
import { logDiagnostic } from '../../mss/logging/diagnostic-sink.js';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { loadActorContractPolicy } from '../../worker/actor-register.js';
import { healthReasonOf } from '../../resource-ledger/host-registry.js';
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
  /** GUARDIAN-HOST-HEAL: a registry-down host older than this is red in the tick report */
  readonly silentDownRedMin: number;
  /** the LAN (second) path ssh ConnectTimeout */
  readonly altPathTimeoutSec: number;
  /** failure class → who repairs and what the Rx asks */
  readonly failureClasses: Readonly<Record<ProbeFailureClass, { owner: string; action: string }>>;
}

/** GUARDIAN-HOST-HEAL: why a self-probe failed (the repair differs per class). */
export const PROBE_FAILURE_CLASSES = ['tailnet-tcp-blocked', 'tailnet-offline', 'timeout', 'ssh-refused', 'auth', 'net-unreachable', 'probe-command-failed', 'unknown'] as const;
export type ProbeFailureClass = typeof PROBE_FAILURE_CLASSES[number];

/** Pure: one failed ssh probe → its class. Tailnet offline wins (nothing else can be judged) · then the ssh words · a timeout with
 *  tailnet online is the tailnet-TCP hole (12-16 an office gate host: ping ok · :22 timeout · LAN :22 open).
 *  A local spawn error other than timeout is not evidence of remote transport failure. */
export function classifyProbeFailure(o: { stderr: string; rc: number | null; tailnet: 'online' | 'offline' | 'unknown'; errorCode?: string | null }): ProbeFailureClass {
  if (o.errorCode && o.errorCode !== 'ETIMEDOUT') return 'probe-command-failed';
  if (o.tailnet === 'offline') return 'tailnet-offline';
  const e = o.stderr.toLowerCase();
  if (/permission denied|host key verification failed|too many authentication|remote host identification has changed/u.test(e)) return 'auth';
  if (/connection refused/u.test(e)) return 'ssh-refused';
  if (/no route to host|network is unreachable|could not resolve|name or service not known|nodename nor servname/u.test(e)) return 'net-unreachable';
  // only a timeout is a timeout (r1 should: a spawn ENOENT / EACCES · an empty-stderr rc 1 is unknown, not the tailnet hole)
  if (/timed out|timeout/u.test(e) || o.errorCode === 'ETIMEDOUT') return o.tailnet === 'online' ? 'tailnet-tcp-blocked' : 'timeout';
  return 'unknown';
}

/** Pure: the class a failed observation carries (`class=<c>` in its detail) · null = none. */
export function failureClassOf(o: Pick<WorldHostObservationEvent, 'detail'>): ProbeFailureClass | null {
  const m = /(?:^|\s)class=([a-z-]+)/u.exec(o.detail ?? '');
  return m && (PROBE_FAILURE_CLASSES as readonly string[]).includes(m[1]!) ? m[1] as ProbeFailureClass : null;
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

const failureClassesOf = (v: unknown): HostObservationPolicy['failureClasses'] => {
  if (!v || typeof v !== 'object') throw new Error('host-liveness observations.failure_classes: map required');
  const out = {} as Record<ProbeFailureClass, { owner: string; action: string }>;
  for (const c of PROBE_FAILURE_CLASSES) {
    const r = (v as Record<string, { owner?: unknown; action?: unknown }>)[c];
    if (!r || typeof r.owner !== 'string' || !r.owner.trim() || typeof r.action !== 'string' || !r.action.trim()) throw new Error(`host-liveness observations.failure_classes.${c}: owner ⊕ action required`);
    out[c] = { owner: r.owner.trim(), action: r.action.trim() };
  }
  return out;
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
    silentDownRedMin: num(o.silent_down_red_min, 'silent_down_red_min', 1),
    altPathTimeoutSec: num(o.alt_path_timeout_sec, 'alt_path_timeout_sec', 1),
    failureClasses: failureClassesOf(o.failure_classes),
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
export function isTransportFail(o: Pick<WorldHostObservationEvent, 'signal' | 'ok' | 'rc' | 'detail'>, p: HostObservationPolicy): boolean {
  if (o.ok || !p.transportSignals.includes(o.signal)) return false;
  if (o.signal === 'probe' || o.signal === 'ssh') {
    const failure = failureClassOf(o);
    if (failure === 'probe-command-failed' || failure === 'unknown') return false;
  }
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
  let n = 0, prev = Number.POSITIVE_INFINITY;
  for (let i = obs.length - 1; i >= 0; i--) {
    const o = obs[i]!;
    if (isTransportFail(o, p)) {
      // Probes that run side by side see the same moment. Adjacent failures closer than one probe's time limit form one failure.
      const at = Date.parse(o.at);
      if (!Number.isFinite(at)) continue;
      if (prev - at >= p.probeTimeoutSec * 1000) n++;
      prev = at;
      continue;
    }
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

/** A census is evidence only when fresh, complete, unambiguous and measured by its provider. */
export function cloudHostStatus(root: string, host: string, now: Date, maxAgeMin: number): 'running' | 'stopped' | 'unknown' {
  try {
    const report = JSON.parse(readFileSync(join(root, 'host-registry', 'reconcile', 'last.json'), 'utf8'));
    const age = now.getTime() - Date.parse(report.at);
    if (!Number.isFinite(age) || age < 0 || age > maxAgeMin * 60_000 || !Array.isArray(report.measured) ||
        !Array.isArray(report.unavailable) || !Array.isArray(report.matches)) return 'unknown';
    const hits = report.matches.filter((m: { host?: unknown }) => m && m.host === host);
    if (hits.length !== 1) return 'unknown';
    const hit = hits[0];
    if (typeof hit.provider !== 'string' || !report.measured.includes(hit.provider) || report.unavailable.includes(hit.provider) ||
        typeof hit.state !== 'string') return 'unknown';
    const state = hit.state.toLowerCase();
    if (state === 'running') return 'running';
    if (['stopped', 'terminated', 'deleted'].includes(state)) return 'stopped';
    return 'unknown';
  } catch { return 'unknown'; }
}

/** Probe the actual target through the same gateway job door used by readiness, never the gateway alone. */
export function gatewayHostStatus(host: string, timeoutMs: number): 'reachable' | 'absent' | 'unknown' {
  try {
    const { queueWork } = require('../compute-grant/spot-work.js') as typeof import('../compute-grant/spot-work.js');
    const job = queueWork({ host, kind: 'heal-recipe', repo: process.cwd(), budget: timeoutMs, steps: [{ argv: ['node', '-e', 'process.exit(0)'] }] });
    if (!job) return 'absent';
    return job.waitSync().rc === 0 ? 'reachable' : 'unknown';
  } catch { return 'unknown'; }
}

export type AlternatePaths = { cloud: 'running' | 'stopped' | 'unknown'; gateway: 'reachable' | 'absent' | 'unknown' };

/** Pure: one tick's verdicts. */
export function judgeHostHealth(rows: readonly HostHealthRow[], events: readonly { event: string }[], p: HostObservationPolicy, now: Date, fresh: readonly WorldHostObservationEvent[] = [], alternate?: (host: string, probeAllowed: boolean) => AlternatePaths): HostHealthJudgement {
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
      // A successful alternate SSH probe is positive evidence that only the tailnet path is lost.
      // Only trust the newest self-probe: an older LAN success must not mask a later failure.
      const latestProbe = [...obs].reverse().find(o => o.signal === 'ssh' && o.source === 'guardian:self-probe');
      if (latestProbe && !latestProbe.ok && /(?:^|\s)alt=lan-ok\([^)]+\)(?:\s|$)/u.test(latestProbe.detail ?? '')) {
        held.push({ host: r.host, why: 'one path lost: tailnet SSH failed, LAN SSH reachable' }); continue;
      }
      if (r.hq) { held.push({ host: r.host, why: `HQ is never downed by observations (${streak} transport failures)` }); continue; }
      if (commonFailure) { held.push({ host: r.host, why: `common failure ${failing}/${newest.length} hosts — HQ-side outage, no host is downed` }); continue; }
      if (alternate && fresh.some(o => o.host === r.host)) {
        let paths: AlternatePaths;
        try { paths = alternate(r.host, fresh.some(o => o.host === r.host)); } catch { paths = { cloud: 'unknown', gateway: 'unknown' }; }
        if (paths.cloud === 'running' || paths.gateway === 'reachable') {
          held.push({ host: r.host, why: `one path lost: cloud=${paths.cloud} gateway=${paths.gateway}` }); continue;
        }
        const lanFailedNow = fresh.some(o => o.host === r.host && o.signal === 'ssh' && !o.ok && o.source === 'guardian:self-probe' && /(?:^|\s)alt=lan-fail\([^)]+\)(?:\s|$)/u.test(o.detail ?? ''));
        if (paths.cloud !== 'stopped' || paths.gateway !== 'absent' || !lanFailedNow) {
          held.push({ host: r.host, why: `host down unconfirmed: cloud=${paths.cloud} gateway=${paths.gateway}` }); continue;
        }
      }
      transitions.push({ host: r.host, from: r.health, to: p.downHealth, evidence: tail,
        reason: `host-health: ${streak} transport failures in a row within ${p.windowMin}m (${tail.join(' · ')}) — reversible: ssh ⊕ tailnet ok ×${p.recoverConsecutiveOk} → ${p.readyHealth}` });
      continue;
    }
    const reflexRecovered = reflexLeaseHold(r.reason) && p.recoverRequires.every(signal =>
      fresh.some(o => o.host === r.host && o.signal === signal && o.ok)) &&
      !fresh.some(o => o.host === r.host && isTransportFail(o, p));
    if (health === p.downHealth && (reflexRecovered || (streak === 0 && recovered(obs, p)))) {
      // a down row with no reason at all is read as a transport down (12-16 elangram: down · reason empty → held forever) — a disk or
      // maintenance down must name its reason, and a named reason outside the tokens is still held
      const why = (r.reason ?? '').trim().toLowerCase();
      if (!reflexRecovered && why && !p.recoverReasonTokens.some(t => why.includes(t.toLowerCase()))) { held.push({ host: r.host, why: `down for another reason («${(r.reason ?? '').slice(0, 80)}») — not lifted by transport probes` }); continue; }
      const ev = obs.filter(o => o.ok && p.recoverRequires.includes(o.signal)).slice(-p.recoverRequires.length * p.recoverConsecutiveOk).map(brief);
      transitions.push({ host: r.host, from: r.health, to: p.readyHealth, evidence: ev,
        reason: `host-health: recovered — ${p.recoverRequires.join(' ⊕ ')} ok ${reflexRecovered ? 'in the current tick (lease reflex)' : `×${p.recoverConsecutiveOk}`} after the last failure (${ev.join(' · ')})` });
    }
  }
  return { transitions, held, commonFailure };
}

/** Pure: the hosts the guardian probes itself this tick — every down row (recovery) ⊕ every candidate nobody observed lately.
 *  REPAIR-SLOTS-MSB1-DOWN-RECOVER (OP 12-16 08:2x): a down host that answers again (an ok transport observation inside the window —
 *  e.g. the lease probe's `probe ok` every minute) comes before the long-dead down rows. 12-16 07:21 KST msb1 was downed by
 *  `probe` failures; only ssh ⊕ tailnet lift a down, only the self-probe writes them, and the 4-probe budget went every tick to
 *  dead rows (aws2 · elangram · relay · hq-cloud…) sorted oldest-first — msb1's fresh `probe ok` sorted it last, so it stayed
 *  down for an hour after the tailnet came back and every PR repair batch was refused «waiting for room». */
export function selfProbeTargets(rows: readonly HostHealthRow[], events: readonly { event: string }[], p: HostObservationPolicy, now: Date): string[] {
  const silentFrom = now.getTime() - p.selfProbeWhenSilentMin * 60_000;
  const windowFrom = now.getTime() - p.windowMin * 60_000;
  const lastAt = new Map<string, number>();
  const lastOkAt = new Map<string, number>();
  const lastSelfProbeAt = new Map<string, number>();
  for (const e of events) {
    if (e.event !== 'world-host-observation') continue;
    const o = e as WorldHostObservationEvent; const t = Date.parse(o.at);
    if (!Number.isFinite(t)) continue;
    if (t > (lastAt.get(o.host) ?? 0)) lastAt.set(o.host, t);
    if (o.ok && p.transportSignals.includes(o.signal) && t >= windowFrom && t > (lastOkAt.get(o.host) ?? 0)) lastOkAt.set(o.host, t);
    if (o.source === 'guardian:self-probe' && t > (lastSelfProbeAt.get(o.host) ?? 0)) lastSelfProbeAt.set(o.host, t);
  }
  const down = (r: HostHealthRow) => Number(r.health === p.downHealth);
  const ordered = rows.filter(r => !r.hq && r.health !== 'standby' && (r.health === p.downHealth || (lastAt.get(r.host) ?? 0) < silentFrom))
    .sort((a, b) => down(b) - down(a) || (lastAt.get(a.host) ?? 0) - (lastAt.get(b.host) ?? 0) || a.host.localeCompare(b.host));
  // r1 must (no starvation): answering down hosts take at most budget − 1 slots — the rest stays on the old order, so a set of
  // answering hosts that never meet ssh ⊕ tailnet cannot keep every other down row from its probe forever.
  const budget = p.selfProbeMaxPerTick;
  // among down rows the fair key is «longest since the guardian probed it itself» — an outside observer (the lease probe every minute)
  // refreshes every row's lastAt at once, so lastAt alone never rotates the dead rows (r2d)
  const byProbe = (a: HostHealthRow, b: HostHealthRow) => (lastSelfProbeAt.get(a.host) ?? 0) - (lastSelfProbeAt.get(b.host) ?? 0);
  // A complete successful self-probe that has not yet met hysteresis is owed a follow-up.
  // Derive it from the observation ledger so a restarted guardian retains the same ordering.
  const byHost = observationsByHost(events, p, now);
  const pending = (r: HostHealthRow): boolean => {
    if (r.health !== p.downHealth) return false;
    const obs = byHost.get(r.host) ?? [];
    const self = obs.filter(o => o.source === 'guardian:self-probe');
    const latest = self.at(-1);
    if (!latest || recovered(obs, p)) return false;
    return p.recoverRequires.every(signal => self.some(o => o.at === latest.at && o.signal === signal && o.ok))
      && !obs.some(o => Date.parse(o.at) > Date.parse(latest.at) && isTransportFail(o, p));
  };
  const answeringDown = ordered.filter(r => r.health === p.downHealth && lastOkAt.has(r.host)).sort((a, b) => Number(pending(b)) - Number(pending(a)) || byProbe(a, b));
  const darkDown = ordered.filter(r => r.health === p.downHealth && !lastOkAt.has(r.host)).sort(byProbe);
  // budget − 1 slots for answering down rows · budget 1 (r4d · stateless, any tick interval): the one slot goes to whichever of the
  // best answering row and the best non-answering down row the guardian probed longest ago — probing refreshes that row's key, so
  // the two take turns and a tick never probes more than the budget
  const answeringSlots = budget > 1 ? budget - 1
    : answeringDown.length > 0 && (darkDown.length === 0 || byProbe(answeringDown[0]!, darkDown[0]!) <= 0) ? 1 : 0;
  const first = answeringDown.slice(0, answeringSlots);
  const picked = new Set(first.map(r => r.host));
  // the rest: non-answering down rows first (a dead row's lastAt moves with every failed probe, so lastAt alone could hand these slots
  // to answering leftovers too), then answering leftovers, then the silent ready rows — each in the old order
  const rank = (r: HostHealthRow) => r.health !== p.downHealth ? 2 : lastOkAt.has(r.host) ? 1 : 0;
  const rest = ordered.filter(r => !picked.has(r.host)).map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || (rank(a.r) < 2 ? byProbe(a.r, b.r) : 0) || a.i - b.i).map(x => x.r);
  const ranked = [...first, ...rest].sort((a, b) => Number(reflexLeaseHold(b.reason)) - Number(reflexLeaseHold(a.reason)));
  const followups = answeringDown.filter(pending);
  const followupHosts = new Set(followups.map(r => r.host));
  return [...followups, ...ranked.filter(r => !followupHosts.has(r.host))]
    .slice(0, budget).map(r => r.host);
}

/** One observation row (observers call this through `recordHostObservation`). */
export function hostObservation(o: { host: string; signal: HostObservationSignal; ok: boolean; source: string; rc?: number | null; detail?: string; at?: string; by?: string }): WorldHostObservationEvent {
  return { event: 'world-host-observation', at: o.at ?? new Date().toISOString(), by: o.by ?? o.source, host: o.host, signal: o.signal, ok: o.ok, source: o.source,
    ...(o.rc !== undefined && o.rc !== null ? { rc: o.rc } : {}), ...(o.detail ? { detail: o.detail.slice(0, 300) } : {}) };
}

/** The guardian lease probe's rows (one per probed host · no second ssh): a tailnet-offline probe is a tailnet observation, every
 *  other a probe observation carrying the ssh rc. HOST-PROBE-RC-NOT-TRANSPORT (12-17 elangram): a Windows host answers ssh but the
 *  POSIX script fails rc 1 — without the rc that counted as a transport failure and reset ssh ⊕ tailnet recovery forever; with it,
 *  policy transport_rc (128 · 255) decides — rc 1 / 0 is «answered, probe not runnable», not «unreachable». */
export function leaseProbeObservations(probes: readonly Pick<import('../../guardian-agent/hosts.js').HostProbe, 'host' | 'reachable' | 'rc' | 'why' | 'commandFailure' | 'rawOutput'>[], at: string): WorldHostObservationEvent[] {
  return probes.map(p => {
    const base = { host: p.host, source: 'guardian:lease-probe', by: 'GUARDIAN', at };
    if (p.why === 'tailnet offline') return hostObservation({ ...base, signal: 'tailnet', ok: false, detail: p.why });
    const detail = p.commandFailure
      ? `class=${p.commandFailure} ${p.rawOutput ? 'base64=' + p.rawOutput.toString('base64') : p.why}`
      : p.why;
    return hostObservation({ ...base, signal: 'probe', ok: p.reachable, ...(p.rc !== undefined ? { rc: p.rc } : {}), ...(detail ? { detail } : {}) });
  });
}

function guardianProbe(row: WorldHostObservationEvent): boolean {
  return row.source === 'guardian:lease-probe' || row.source === 'guardian:self-probe';
}

/** Same observation ignoring the timestamp — a lease probe or self-probe that repeats ok/fail/rc/detail is not a new fact. */
function sameHostObservation(a: WorldHostObservationEvent, b: WorldHostObservationEvent): boolean {
  return a.host === b.host && a.signal === b.signal && a.ok === b.ok
    // Both guardian paths report tailnet offline. Keep independent transport evidence distinct.
    && (a.source === b.source || (a.signal === 'tailnet' && guardianProbe(a) && guardianProbe(b)))
    && (a.rc ?? null) === (b.rc ?? null) && (a.detail ?? '') === (b.detail ?? '');
}

/** RES-LEDGER-WRITE-ON-CHANGE: keep a row when it differs from that host+signal's newest ledger row, or when the newest
 *  row is older than the actor keepalive (graphs/policies/actor-contract.yaml heartbeat_refresh_min). A same-pulse
 *  duplicate (lease probe and self-probe carrying the same fact) is one row. */
function observationWrites(rows: readonly WorldHostObservationEvent[], prior: readonly { event: string }[], keepaliveMs: number): WorldHostObservationEvent[] {
  const last = new Map<string, WorldHostObservationEvent>();
  for (const e of prior) {
    if (e.event !== 'world-host-observation') continue;
    const o = e as WorldHostObservationEvent;
    // Ledger order is the order written. A later row of the same host+signal replaces it even when its timestamp is older
    // (a batch can record several minutes of one signal at once — the tail is what the next pulse repeats).
    last.set(`${o.host}|${o.signal}`, o);
  }
  const out: WorldHostObservationEvent[] = [];
  for (const row of rows) {
    // Independent transport attempts count toward the failure streak, even with identical results.
    if (!guardianProbe(row)) {
      last.set(`${row.host}|${row.signal}`, row);
      out.push(row);
      continue;
    }
    const key = `${row.host}|${row.signal}`;
    const prev = last.get(key);
    const age = prev ? Date.parse(row.at) - Date.parse(prev.at) : Number.POSITIVE_INFINITY;
    if (prev && sameHostObservation(prev, row) && Number.isFinite(age) && age >= 0 && age < keepaliveMs) continue;
    out.push(row);
    last.set(key, row);
  }
  return out;
}

// The guardian can exit between pulses. Keep the timestamps of consecutive failures
// beside this universe's ledger, so the policy window can age them out individually.
type LeaseStreak = { at: number; failures: number[] };
const streakPath = (ledger: string) => ledger + '.lease-streaks.json';

function leaseStreaks(ledger: string, since: number): Map<string, LeaseStreak> {
  const saved = readJson<Record<string, LeaseStreak>>(streakPath(ledger));
  const streaks = new Map<string, LeaseStreak>();
  for (const [host, row] of Object.entries(saved ?? {})) {
    if (!Number.isFinite(row?.at) || row.at < since || !Array.isArray(row.failures)) continue;
    const failures = row.failures.filter(t => Number.isFinite(t) && t >= since && t <= row.at);
    streaks.set(host, { at: row.at, failures });
  }
  return streaks;
}

/** Under the existing ledger lock, before write-on-change filters the batch.
 * A repeated host in the same pulse or a delayed older batch cannot advance the count. */
function countLeaseFailures(ledger: string, rows: readonly WorldHostObservationEvent[]): void {
  const probes = rows.filter(r => r.source === 'guardian:lease-probe');
  if (!probes.length) return;
  const policy = loadHostObservationPolicy();
  const since = Math.max(...probes.map(r => Date.parse(r.at))) - policy.windowMin * 60_000;
  const streaks = leaseStreaks(ledger, since);
  for (const row of probes) {
    const at = Date.parse(row.at);
    const last = streaks.get(row.host);
    if (!Number.isFinite(at) || at < since || (last && last.at >= at)) continue;
    const failures = isTransportFail(row, policy) ? [...(last?.failures ?? []), at] : [];
    streaks.set(row.host, { at, failures });
  }
  writeJsonAtomic(streakPath(ledger), Object.fromEntries(streaks));
}

export function leaseReclaimHosts(ledger: string, now: Date, depth: number, trigger: 'watch' | 'lease'): Set<string> {
  const since = now.getTime() - loadHostObservationPolicy().windowMin * 60_000;
  const urgent = new Set<string>();
  for (const [host, row] of leaseStreaks(ledger, since)) {
    if (row.at > now.getTime() || (trigger === 'lease' && row.at !== now.getTime())) continue;
    if (row.failures.length >= depth) urgent.add(host);
  }
  return urgent;
}

let observationKeepaliveMs: number | undefined;

/** Count answered failures before write-on-change coalesces identical lease observations. */
export function leaseCommandCounts(probes: Parameters<typeof leaseProbeObservations>[0]) {
  const counts = { 'probe-command-failed': 0, unknown: 0 };
  for (const probe of probes) if (probe.commandFailure) counts[probe.commandFailure]++;
  return counts;
}

/** Append observations to the lease ledger (validated · one lock). Never throws — an observer is never broken by its report.
 *  Unchanged lease/self-probe facts inside the keepalive window are not appended (RES-LEDGER-WRITE-ON-CHANGE). */
/** SPOT-RECLAIM-DETECT-LAG: record lease probe rows at probe time — one row builder (with the ssh rc) the guardian pulse and the
 *  proof scenes share (HOST-PROBE-RC-NOT-TRANSPORT). Lives in the kit, not the supervisor path (PLUGIN-FIRST-RATCHET). */
export function recordLeaseProbes(probes: Parameters<typeof leaseProbeObservations>[0], now: Date, path?: string): boolean {
  const counts = leaseCommandCounts(probes);
  if (counts['probe-command-failed'] || counts.unknown) {
    try { logDiagnostic('guardian.lease', 'command-failures', counts, { level: 'warn' }); }
    catch { /* A diagnostic failure must not drop the observation. */ }
  }
  return recordHostObservations(leaseProbeObservations(probes, now.toISOString()), path);
}

export function recordHostObservations(rows: readonly WorldHostObservationEvent[], path?: string): boolean {
  if (!rows.length) return true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const ledger = path ?? r.resourceLedgerPath();
    if (!rows.some(guardianProbe)) {
      r.recordWorldEvents(rows as unknown as readonly WorldLedgerEvent[], ledger);
      return true;
    }
    const keepalive = observationKeepaliveMs ??= loadActorContractPolicy().refreshMs;
    let counted = true;
    r.recordWorldEventsWith(ledger, prior => {
      try { countLeaseFailures(ledger, rows); }
      catch (error) {
        counted = false;
        try { logDiagnostic('guardian.lease', 'streak-write-failed', { error: String(error) }, { level: 'warn' }); }
        catch { /* Keep recording observations even if diagnostics fail. */ }
      }
      return observationWrites(rows, prior, keepalive) as unknown as readonly WorldLedgerEvent[];
    });
    return counted;
  } catch { return false; }
}

/** Live probe: tailnet presence ⊕ one ssh `exit 0` (BatchMode · ConnectTimeout). Two observations, source guardian:self-probe.
 *  HOST-HEALTH-WINDOWS-PROBE (12-16): `exit 0` answers rc 0 in cmd.exe · PowerShell · sh alike — the old `true` is not a cmd.exe
 *  command (rc 1), so a Windows host (elangram) once down could never answer ssh ok and never recovered. No OS branch, no host literal. */
export function selfProbe(host: string, p: HostObservationPolicy, now = new Date(), deps: {
  ssh?: typeof spawnSync; tailnet?: (h: string) => 'online' | 'offline' | 'unknown';
  /** GUARDIAN-HOST-HEAL second path: the LAN IP tailscale reaches the peer on (live: tailscale status CurAddr) · null = none */
  lanIp?: (h: string) => string | null;
} = {}): WorldHostObservationEvent[] {
  const at = now.toISOString(); const out: WorldHostObservationEvent[] = [];
  let tn: 'online' | 'offline' | 'unknown' = 'unknown';
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    tn = (deps.tailnet ?? (require('../resource-facts/availability.js') as typeof import('../resource-facts/availability.js')).liveTailnetPresence)(host);
  } catch { tn = 'unknown'; }
  if (tn !== 'unknown') out.push(hostObservation({ host, signal: 'tailnet', ok: tn === 'online', source: 'guardian:self-probe', by: 'GUARDIAN', at, detail: `tailnet ${tn}` }));
  const r = (deps.ssh ?? spawnSync)('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${Math.max(1, p.probeTimeoutSec - 2)}`, host, 'exit 0'], { encoding: 'utf8', timeout: p.probeTimeoutSec * 1000 });
  const rc = typeof r.status === 'number' ? r.status : 255;
  if (rc === 0) { out.push(hostObservation({ host, signal: 'ssh', ok: true, source: 'guardian:self-probe', by: 'GUARDIAN', at })); return out; }
  // GUARDIAN-HOST-HEAL: classify the failure · try the second path (same alias · same key alias · only HostName swapped to the LAN IP
  // tailscale itself reaches the peer on). The second path never counts as ssh ok — consumers use the alias — it names the repair.
  const err = String(r.stderr || r.error?.message || '').trim();
  const cls = classifyProbeFailure({ stderr: err, rc: typeof r.status === 'number' ? r.status : null, tailnet: tn, errorCode: (r.error as NodeJS.ErrnoException | undefined)?.code ?? null });
  let alt = 'none';
  if (cls !== 'auth' && cls !== 'probe-command-failed') {
    let ip: string | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      ip = (deps.lanIp ?? (require('../resource-facts/availability.js') as typeof import('../resource-facts/availability.js')).liveTailnetDirectLanIp)(host);
    } catch { ip = null; }
    if (ip) {
      const a = (deps.ssh ?? spawnSync)('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${p.altPathTimeoutSec}`, '-o', `HostName=${ip}`, '-o', `HostKeyAlias=${host}`, '-o', 'StrictHostKeyChecking=yes', host, 'exit 0'], { encoding: 'utf8', timeout: (p.altPathTimeoutSec + 2) * 1000 });
      // HOST-SELF-HEAL-ACT (OP 12-18): the LAN IP's host key is checked under the alias (known_hosts reuse) — a new key is never accepted
      alt = a.status === 0 ? `lan-ok(${ip})` : `lan-fail(${ip})`;
    }
  }
  out.push(hostObservation({ host, signal: 'ssh', ok: false, rc, source: 'guardian:self-probe', by: 'GUARDIAN', at,
    detail: `class=${cls} alt=${alt} · ${err || `rc ${rc}`}` }));
  return out;
}

export interface HostHealthTickDeps {
  readonly now: Date;
  readonly policy: HostObservationPolicy;
  /** the candidate hosts (active registry rows · retired hosts are never judged) */
  rows(): HostHealthRow[];
  events(): readonly { event: string }[];
  probe(host: string): WorldHostObservationEvent[];
  alternate?(host: string, probeAllowed: boolean): AlternatePaths;
  record(rows: readonly (WorldHostObservationEvent | WorldHostCognitionEvent)[]): void;
  /** the one write (writeHost by GUARDIAN) → the health the row reads afterwards (verify) */
  write(host: string, health: string, reason: string): string | null;
  /** ELAN-V2 RX-LEDGER: one kit/elan-ledger Rx per transition (verified when the row reads back · open on the guardian's next
   *  pulse when it does not, then OP → DIRECTOR) · absent = the cognition rows only */
  rx?: { readonly policy: ElanLedgerPolicy; append(rows: readonly RxRow[]): void; appendOnce?(rows: readonly RxRow[]): void };
}

/** GUARDIAN-HOST-HEAL: one registry-down host · how long · why · who repairs · red when older than silent_down_red_min. */
export interface HostDownAging {
  readonly host: string;
  /** when the guardian downed it (its newest down cognition row in the ledger) · null = before the ledger window / by another writer */
  readonly downSince: string | null;
  readonly downMin: number | null;
  readonly class: ProbeFailureClass | null;
  readonly alt: string | null;
  /** HOST-SELF-HEAL-ACT: when that classified failure was observed (the repair ladder reads only a fresh one) */
  readonly classAt?: string | null;
  readonly owner: string | null;
  readonly action: string | null;
  readonly red: boolean;
}

export interface HostHealthTickReport {
  readonly at: string;
  readonly probed: string[];
  readonly applied: HostHealthTransition[];
  readonly failed: Array<HostHealthTransition & { after: string | null }>;
  readonly held: ReadonlyArray<{ host: string; why: string }>;
  readonly commonFailure: boolean;
  /** GUARDIAN-HOST-HEAL: every registry-down host with its class ⊕ repair owner (red = down too long — a down is never quiet) */
  readonly downAging?: readonly HostDownAging[];
  /** Durable HEAL incident ids or retryable handoff errors from the live tick. */
  readonly healHandoffs?: ReadonlyArray<{ host: string; id?: string; error?: string }>;
  /** HOST-RECOVERED-TRIGGER (live tick only): hosts whose recovery emitted a `host.recovered` event · and the ones debounced */
  readonly recoverySteps?: readonly string[];
  readonly recoveredEvents?: readonly string[];
  readonly recoveredSkipped?: ReadonlyArray<{ host: string; why: string }>;
}

/** One guardian tick: self-probe the silent ⊕ down hosts · judge · write · verify · leave one cognition row per transition. */
export function hostHealthTick(d: HostHealthTickDeps): HostHealthTickReport {
  const rows = d.rows();
  const before = d.events();
  const probed = selfProbeTargets(rows, before, d.policy, d.now);
  const fresh = probed.flatMap(h => d.probe(h));
  // A down candidate needs a current second-path probe even when outside observers kept it non-silent.
  if (d.alternate) {
    const observations = observationsByHost([...before, ...fresh], d.policy, d.now);
    const lastSelfProbe = (host: string) => Math.max(0, ...(observations.get(host) ?? []).filter(o => o.source === 'guardian:self-probe').map(o => Date.parse(o.at) || 0));
    for (const row of [...rows].sort((a, b) => lastSelfProbe(a.host) - lastSelfProbe(b.host) || a.host.localeCompare(b.host))) {
      if (probed.length >= d.policy.selfProbeMaxPerTick) break;
      if (!row.hq && !probed.includes(row.host) && d.policy.downFrom.includes(row.health ?? d.policy.readyHealth) &&
          failStreak(observations.get(row.host) ?? [], d.policy) >= d.policy.downAfterConsecutiveFail) {
        probed.push(row.host);
        fresh.push(...d.probe(row.host));
      }
    }
  }
  if (fresh.length) d.record(fresh);
  const j = judgeHostHealth(rows, [...before, ...fresh], d.policy, d.now, fresh, d.alternate);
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
        door: 'world.host.set', due: new Date(d.now.getTime() + p.rx.handoffDueMin * 60_000).toISOString(), verify: `probe:host-health:${t.host}=${t.to}` }, d.now, p, { actReceipt: true });
      return failedHosts.has(t.host) ? { ...r, why: 'the write did not read back — the next pulse retries, then the chain' } : { ...r, status: 'verified' as const, why: 'the registry row reads it back' };
    }));
  }
  const downAging = hostDownAging(rows, [...before, ...fresh], applied, d.policy, d.now);
  if (d.rx) {
    // one repair Rx per down host ⊕ class per KST-agnostic UTC day (appendOnce dedupes) — the Rx chain hands it on when unverified
    const p = d.rx.policy; const day = d.now.toISOString().slice(0, 10);
    const repairs = downAging.filter(a => a.class && a.owner && a.action).map(a => rxRow({
      // RX-VERIFY-MACHINE-PROBE (#47085): the writer is the host-liveness organ (its owner is often GUARDIAN — a self row is refused) and
      // the verify is the registry read probe — a prose verify threw on every classified down host (#47067 ⊕ #47085 crossing)
      id: `host-repair:${a.host}:${a.class}:${day}`, elan: 'HOST-LIVENESS', kpi: 'host_health', actor: a.owner!, door: 'world.host.health-tick',
      symptom: `${a.host} down${a.downMin !== null ? ` ${a.downMin}m` : ''} · class ${a.class}${a.alt ? ` · ${a.alt}` : ''} — ${a.action}`.slice(0, 1000),
      due: new Date(d.now.getTime() + p.rx.handoffDueMin * 60_000).toISOString(), verify: `probe:host-health:${a.host}=${d.policy.readyHealth}` }, d.now, p));
    if (repairs.length) (d.rx.appendOnce ?? d.rx.append)(repairs);
  }
  return { at: d.now.toISOString(), probed, applied, failed, held: j.held, commonFailure: j.commonFailure, downAging };
}

/** Pure: every row still down after this tick → since when (its newest down cognition row) · class (its newest classified ssh
 *  failure) · owner ⊕ action from the policy · red past silent_down_red_min (unknown since = red: nobody can say it is fresh). */
export function hostDownAging(rows: readonly HostHealthRow[], events: readonly { event: string }[], applied: readonly HostHealthTransition[], p: HostObservationPolicy, now: Date): HostDownAging[] {
  const after = new Map(rows.map(r => [r.host, r.health]));
  for (const t of applied) after.set(t.host, t.to);
  const sshOk = new Map<string, number>();
  const downAt = new Map<string, number>(); const lastAt = new Map<string, number>(); const cls = new Map<string, { c: ProbeFailureClass; alt: string | null; t: number }>();
  for (const e of events) {
    if (e.event === 'world-host-cognition') {
      const c = e as WorldHostCognitionEvent; const t = Date.parse(c.at);
      // the newest ACTED transition decides: a later ready (recovered, then down again by someone else) voids the old down time
      if (!Number.isFinite(t) || c.result !== 'acted' || !c.changeKey?.startsWith(`host-health:${c.host}:`) || t <= (lastAt.get(c.host) ?? 0)) continue;
      lastAt.set(c.host, t);
      if (c.changeKey.startsWith(`host-health:${c.host}:${p.downHealth}:`)) downAt.set(c.host, t); else downAt.delete(c.host);
    } else if (e.event === 'world-host-observation') {
      const o = e as WorldHostObservationEvent; const t = Date.parse(o.at);
      // now measures down duration. A recovery recorded after the tick started still supersedes older failures.
      if (o.ok && o.signal === 'ssh' && Number.isFinite(t)) sshOk.set(o.host, Math.max(t, sshOk.get(o.host) ?? 0));
      if (o.ok || (o.signal !== 'ssh' && o.signal !== 'probe') || !Number.isFinite(t)) continue;
      const c = failureClassOf(o);
      if (c && t > (cls.get(o.host)?.t ?? 0)) cls.set(o.host, { c, alt: /alt=(\S+)/u.exec(o.detail ?? '')?.[1] ?? null, t });
    }
  }
  for (const t of applied) if (t.to === p.downHealth) downAt.set(t.host, now.getTime());
  return rows.filter(r => after.get(r.host) === p.downHealth).map(r => {
    const since = downAt.get(r.host) ?? null;
    const downMin = since === null ? null : Math.round((now.getTime() - since) / 60_000);
    const failure = cls.get(r.host);
    const k = failure && failure.t > (sshOk.get(r.host) ?? 0) ? failure : null;
    const fc = k ? p.failureClasses[k.c] : null;
    return { host: r.host, downSince: since === null ? null : new Date(since).toISOString(), downMin, class: k?.c ?? null, alt: k?.alt && k.alt !== 'none' ? k.alt : null, classAt: k ? new Date(k.t).toISOString() : null,
      owner: fc?.owner ?? null, action: fc?.action ?? null, red: downMin === null || downMin >= p.silentDownRedMin };
  }).sort((a, b) => (b.downMin ?? Infinity) - (a.downMin ?? Infinity) || a.host.localeCompare(b.host));
}

/** HOST-RX-VERIFY-CLOSE: the `host-health` machine probe (RX-VERIFY-MACHINE-PROBE) over a registry health read · other kinds → null
 *  (unmeasured · the due clock moves them) · an unknown host → null. Pure over `healthOf`. */
export function hostHealthProbe(healthOf: (host: string) => string | null): (p: { kind: string; arg: string }) => boolean | null {
  return p => {
    if (p.kind !== 'host-health') return null;
    const i = p.arg.lastIndexOf('=');
    if (i <= 0) return null;
    const h = healthOf(p.arg.slice(0, i));
    return h === null ? null : h === p.arg.slice(i + 1);
  };
}

/** Pure: the reason of the write that moved (or named) a host's health — lives with its writer (host-registry · planHostWrite reads it). */
export { healthReasonOf };

/** The live tick: candidates = active registry hosts (resource facts) · health/reason from the world ledger · write = writeHost. */
export function liveHostHealthTick(now = new Date(), opts: {
  ledgerPath?: string; policyPath?: string; stateRoot?: string;
  leases?: readonly import('../../res-graphs/burst.js').Lease[];
  recoveryPorts?: import('../host-readiness/recovery.js').RecoveryPorts;
  /** the network boundary (tailnet ⊕ ssh) — sims replace it; live = selfProbe */
  probe?: (host: string) => WorldHostObservationEvent[];
  /** Simulated gateway transport; live uses the real gateway job door. */
  gateway?: (host: string, timeoutMs: number) => AlternatePaths['gateway'];
} = {}): HostHealthTickReport {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const wr = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  const hr = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
  const rf = require('../resource-facts/facts.js') as typeof import('../resource-facts/facts.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const path = opts.ledgerPath ?? rl.resourceLedgerPath();
  const policy = loadHostObservationPolicy(opts.policyPath);
  reconcileHostLifecycle(path, now, opts.leases ?? (opts.ledgerPath ? [] : undefined));
  // ELAN-V2 RX-LEDGER: the guardian family of the path policy (elan/guardian/rx.jsonl) · swept each pulse (a failed write → OP → DIRECTOR)
  let rxFile: string | null = null; let rxPolicy: ElanLedgerPolicy | null = null;
  try {
    rxPolicy = loadElanLedgerPolicy();
    const stateRoot = opts.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
    rxFile = rxPath(stateRoot, 'guardian', {}, rxPolicy);
    // HOST-RX-VERIFY-CLOSE: the sweep reads `probe:host-health:<host>=<health>` off the registry — a host back to ready closes its
    // repair Rx (verified) instead of climbing the chain as unmeasured
    // Read once, before the lock: the resource ledger is 130 MB (1-2 s a read), and reading it again for every open host prescription held
    // this file's lock past the 6 s other writers wait (12-23 11:21, HEAL: «timed out at elan/guardian/rx.jsonl.lock»).
    const actors = wr.foldWorld(rl.readResourceLedger(path), now).actors;
    const hostProbe = hostHealthProbe(host => {
      const row = hr.hostRowOf(actors, host);
      return row ? row.health ?? policy.readyHealth : null;
    });
    const readFileProbe = fileProbe(stateRoot);
    sweepRxFile(rxFile, now, () => null, rxPolicy, probe => probe.kind === 'host-health' ? hostProbe(probe) : readFileProbe(probe));
  } catch { rxFile = null; /* the cognition rows still carry the transition */ }
  let seen: readonly { event: string }[] = [];
  const rowOf = (host: string) => { const actors = wr.foldWorld(rl.readResourceLedger(path), new Date()).actors; return hr.hostRowOf(actors, host); };
  // Health monitoring includes services. Only worker roles enter the worker repair queue.
  // workerHosts() also requires healthy transport, which would exclude every down worker.
  const workers = new Set<string>();
  const revisions = new Map<string, number | undefined>();
  let report = hostHealthTick({
    now, policy,
    rows: () => {
      const events = rl.readResourceLedger(path);
      const actors = wr.foldWorld(events, now).actors;
      // GUARDIAN-OP-ANSWER-NOT-APPLIED: only registry rows are judged — a code-default seed host that was never registered cannot be
      // written (refused «not in the registry»), and judging it re-appended the same refusal every tick (12-11 ~680×/day).
      return rf.resourceFacts({ ledgerPath: path, fresh: true, now }).hosts.filter(f => (f.state ?? 'active') === 'active' && hr.hostRowOf(actors, f.host)?.registered === true).map(f => {
        const row = hr.hostRowOf(actors, f.host);
        if (!f.hq && f.roles.some(role => WORKER_ROLES.includes(role))) workers.add(f.host);
        revisions.set(f.host, row?.registryHealthRevision);
        // the reason of the write that MOVED health — a later tag / proposal row overwrites meta.registryReason but not the health
        // (12-17 elangram: an OP tag proposal at 09:52 replaced the transport reason → «down for another reason» held it forever)
        const reason = row ? healthReasonOf(events, f.host) : null;
        return { host: f.host, health: row?.health ?? null, reason, hq: f.hq };
      });
    },
    events: () => (seen = rl.readResourceLedger(path)),
    alternate: (host, probeAllowed) => {
      const root = opts.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
      const cloud = cloudHostStatus(root, host, now, policy.windowMin);
      // A running instance already prevents down; avoid an unnecessary gateway job.
      const gateway = cloud === 'running' || !probeAllowed ? 'unknown' : (opts.gateway ?? gatewayHostStatus)(host, policy.probeTimeoutSec * 1000);
      return { cloud, gateway };
    },
    probe: h => (opts.probe ? opts.probe(h) : selfProbe(h, policy, now, { lanIp: host => {
      try {
        const availability = require('../resource-facts/availability.js') as typeof import('../resource-facts/availability.js');
        const doctor = require('../../fleet/host-doctor.js') as typeof import('../../fleet/host-doctor.js');
        return availability.liveTailnetDirectLanIp(host) ?? doctor.ledgerLanAddress(host, path, now) ?? null;
      } catch { return null; }
    } })),
    record: r => { recordHostObservations(r as unknown as WorldHostObservationEvent[], path); },
    write: (host, health, reason) => {
      hr.writeHost({ op: 'set', host, by: 'GUARDIAN', reason, health }, { ledgerPath: path, guard: row => row?.state === 'active' && row.registryHealthRevision === revisions.get(host) });
      return rowOf(host)?.health ?? null;
    },
    ...(rxFile && rxPolicy ? { rx: { policy: rxPolicy, append: (rows: readonly RxRow[]) => appendRx(rxFile, rows), appendOnce: (rows: readonly RxRow[]) => { appendRxOnce(rxFile, rows); } } } : {}),
  });
  // Consume the single reconciled liveness result. Repeated ticks update one open incident;
  // appendOnce mails HEAL once, and a failed handoff remains visible for the next tick to retry.
  const healHandoffs: Array<{ host: string; id?: string; error?: string }> = [];
  for (const down of report.downAging ?? []) {
    if (!workers.has(down.host) || (!down.class && down.downSince === null)) continue;
    try {
      const { requestHostHeal } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
      const root = opts.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
      healHandoffs.push({ host: down.host, id: requestHostHeal(root, now.getTime(), down.host, JSON.stringify(down), down.downSince) });
    } catch (error) { healHandoffs.push({ host: down.host, error: String(error) }); }
  }
  if (healHandoffs.length) report = { ...report, healHandoffs };
  const returned = report.applied.filter(t => t.from === policy.downHealth && t.to === policy.readyHealth).map(t => t.host);
  if (returned.length) {
    try {
      const { recoverWorkers } = require('../host-readiness/recovery.js') as typeof import('../host-readiness/recovery.js');
      const root = opts.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
      const { recordSeen } = require('../res-organs/world-rows-live.js') as typeof import('../res-organs/world-rows-live.js');
      recordSeen(root, returned.map(host => ({ host, reachable: true })), now.toISOString());
      const injectedPorts = opts.recoveryPorts;
      const recoveryPorts = injectedPorts ? {
        ...injectedPorts,
        // Older probe doors called the root-disk reading `disk_free_kb`; keep the measured value when the readiness door expects
        // the newer explicit `root_free_kb` name. Live probes already emit the latter, so this only normalizes an injected door.
        ssh: (host: string, script: string, timeoutMs: number) => {
          const result = injectedPorts.ssh(host, script, timeoutMs);
          if (!/^(?:.*\n)?root_free_kb=/mu.test(result.stdout)) {
            const match = /^(?:.*\n)?disk_free_kb=(\d+)\s*$/mu.exec(result.stdout);
            if (match) return { ...result, stdout: `${result.stdout.trimEnd()}\nroot_free_kb=${match[1]}\n` };
          }
          return result;
        },
      } : undefined;
      report = { ...report, recoverySteps: recoverWorkers(root, returned, now, opts.ledgerPath, recoveryPorts) };
    } catch (e) { report = { ...report, recoverySteps: [String(e)] }; }
  }
  // HQ-MOVE-GOES-ON-PAST-A-SERVER-THAT-IS-OFF: a server that missed the new HQ's host key gets it on the first tick it is live again.
  if (!opts.probe && !opts.ledgerPath) {
    try {
      const root = opts.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
      const steps = (require('../../hq/hostkey-return.js') as typeof import('../../hq/hostkey-return.js')).sendLeftHostKeysLive(root, now);
      if (steps.length) report = { ...report, recoverySteps: [...(report.recoverySteps ?? []), ...steps] };
    } catch (e) { report = { ...report, recoverySteps: [...(report.recoverySteps ?? []), `hq-hostkey: ${String(e).slice(0, 200)}`] }; }
  }
  // HOST-RECOVERED-TRIGGER: every applied down → ready → one `host.recovered` trigger event (debounced) · graphs/triggers/
  // host-liveness-recovered.yaml starts what waited for the host. Runs every tick: a pending event whose append failed is retried
  // (#46998 r1 m3 · the transition itself never comes again). A failed emit never breaks the health tick.
  {
    try {
      /* eslint-disable @typescript-eslint/no-require-imports */
      const rc = require('./recovered.js') as typeof import('./recovered.js');
      const te = require('../../loops/trigger-events.js') as typeof import('../../loops/trigger-events.js');
      const stateRoot = opts.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
      /* eslint-enable @typescript-eslint/no-require-imports */
      const ledger = te.triggerEventLedgerPath(stateRoot);
      const r = rc.emitRecovered(report.applied, { now, stateRoot, policy: rc.loadRecoveredPolicy(opts.policyPath), obs: policy, events: seen,
        append: (topic, fields) => { te.appendTriggerEvent(ledger, topic, fields, now); } });
      return r.emitted.length || r.skipped.length ? { ...report, recoveredEvents: r.emitted.map(c => c.host), recoveredSkipped: r.skipped } : report;
    } catch (e) { return { ...report, recoveredSkipped: [{ host: '*', why: `emit failed: ${(e as Error).message.slice(0, 160)}` }] }; }
  }
}
