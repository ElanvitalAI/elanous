import { factsSlaMin } from './availability.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { debug } from '../../debug/log.js';
import { hqNetworkDegraded, hqNetworkStatePath, liveAvailabilityPolicy, liveTailnetProbeError, type ProbeError, liveTransientPeer, type AvailabilityPolicy, type NetworkAvailabilityPolicy } from './availability.js';
import { hostsFor, WORKER_ROLES } from './route.js';
import { resourceFacts } from './facts.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { pulseProbeHosts } from './sweep-hosts.js';
import type { HostFact } from './types.js';
import { probeHost, writeHostFacts, type HostProbe, type ProbeDeps } from '../../guardian-agent/hosts.js';

function probeFact(fact: HostFact, deps: ProbeDeps): HostProbe {
  const windows = fact.tags?.some(tag => tag === 'os:windows' || tag === 'platform:windows');
  return { ...probeHost(fact.host, { ...deps, windows }), ...(fact.hq && { hq: true }), room: { paid: fact.paid, preemptible: fact.preemptible, tags: fact.tags } };
}

/** Standalone Guardian ticks use the same platform selection without the lease-only readiness sweep. */
export function probeTickHosts(facts: readonly HostFact[], deps: ProbeDeps = {}): HostProbe[] {
  const byHost = new Map(facts.map(f => [f.host, f]));
  return pulseProbeHosts(facts).map(host => probeFact(byHost.get(host)!, deps));
}

export function probeLeaseHosts(facts: readonly HostFact[], deps: ProbeDeps = {}): HostProbe[] {
  const byHost = new Map(facts.map(f => [f.host, f]));
  const candidates = facts.filter(f => !f.paid || f.health !== 'reserved' || f.roles.some(role => WORKER_ROLES.includes(role)));
  return pulseProbeHosts(candidates, { readiness: true }).map(host => {
    const fact = byHost.get(host)!;
    const probe = probeFact(fact, deps);
    // Sample capacity without overwriting a reservation or offering a route.
    return { ...probe, paid: fact.paid, ...(fact.paid && fact.health === 'reserved' ? { reserved: true, factsOnly: true } : {}) };
  });
}

/** GUARDIAN-CHILD-ONE-PREP: the body probes and leaves the answers, each with the time it was asked, for the children of the same pulse. */
export function shareLeaseProbes(facts: readonly HostFact[], file: string, probe = probeLeaseHosts, now: () => number = Date.now): HostProbe[] {
  const askedAt = now(), probes = probe(facts);
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(probes.map(({ rawOutput: _raw, ...answer }) => ({ askedAt, answer }))));
    renameSync(tmp, file);
  } catch { /* the children ask for themselves */ }
  return probes;
}

/** A child takes the answers that are young enough and asks only the other hosts again. No file = it asks them all, as before. */
export function reuseLeaseProbes(facts: readonly HostFact[], file: string, maxAgeMin: number, probe = probeLeaseHosts, now: () => number = Date.now): HostProbe[] {
  const young = new Map<string, HostProbe>();
  const measured = (v: unknown) => v === null || typeof v === 'number';
  try {
    for (const row of JSON.parse(readFileSync(file, 'utf8')) as ({ askedAt?: number; answer?: Partial<HostProbe> } | null)[]) {
      const age = typeof row?.askedAt === 'number' ? now() - row.askedAt : NaN, a = row?.answer; // a time that is missing or in the future is no measurement
      if (!(age >= 0 && age <= maxAgeMin * 60_000)) continue; // not-policy: minutes → ms
      if (typeof a?.host === 'string' && typeof a.reachable === 'boolean' && measured(a.load1) && measured(a.ncpu)) young.set(a.host, a as HostProbe);
    }
  } catch { young.clear(); }
  const rest = facts.filter(f => !young.has(f.host));
  const asked = new Map((rest.length ? probe(rest) : []).map(p => [p.host, p]));
  return facts.flatMap(f => young.get(f.host) ?? asked.get(f.host) ?? []);
}

export type HqCheck = string | null | (ProbeError & { failure?: string });

interface Ports {
  hosts?: readonly HostFact[];
  probeDeps?: ProbeDeps;
  checkHq(url: string): HqCheck;
  poolSize(): number;
  publish(event: string, data: Record<string, unknown>): void;
  card(key: string, body: string): number | null;
  transientPeer?(host: string): boolean;
  /** HQ-NET-HOLD-DENOMINATOR: hosts already out of routing before this pulse (declared off · unanswered past unreachable_after_min).
   *  Their silence is old news, not a common-mode outage — they stay out of the failure fraction. */
  outBefore?(host: string): boolean;
}

function scanFacts(hosts: readonly HostFact[], answers: readonly HostProbe[], now: Date,
  freshness: NonNullable<AvailabilityPolicy['freshness']>, ports: Ports) {
  const active = hosts.filter(h => h.state === 'active' && h.registryHealth !== 'standby' && (h.source !== 'default' || h.hq));
  const seen = new Map(answers.map(p => [p.host, p]));
  const extra: HostProbe[] = [];
  const conditions = active.flatMap(h => {
    const stamp = Date.parse(h.factsAt ?? '');
    const ageMin = Number.isFinite(stamp) ? (now.getTime() - stamp) / 60_000 : Infinity;
    if (ageMin <= freshness.maxAgeMin) return [];
    const row = { kind: 'facts-stale', host: h.host, ageMin: Number.isFinite(ageMin) ? ageMin : 'Infinity', lastFactsAt: h.factsAt ?? null };
    ports.publish(row.kind, row);
    return [row];
  });
  // Reuse this tick's regular lease probes. Bound all additional SSH attempts by one shared budget.
  const missing = new Set(conditions.filter(c => !seen.has(c.host)).map(c => c.host));
  const deadline = Date.now() + freshness.timeoutMs;
  for (const h of active) {
    if (!missing.has(h.host)) continue;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const timeoutMs = Math.max(1, Math.floor(remaining / missing.size));
    missing.delete(h.host);
    const probe = probeFact(h, { ...ports.probeDeps, timeoutMs });
    seen.set(h.host, probe);
    if (probe.reachable) extra.push({ ...probe, paid: h.paid, factsOnly: true });
  }
  const reachable = active.filter(h => {
    const p = seen.get(h.host);
    return p ? p.reachable || !!p.commandFailure : h.health !== 'unhealthy';
  });
  const stale = new Set(conditions.map(c => c.host));
  const count = reachable.filter(h => stale.has(h.host)).length;
  return { active, conditions, reachable, count, extra };
}

/** The Guardian pulse owns this state. HQ outages suspend host observations across process restarts. */
export function runHostAvailabilityPulse(
  probes: readonly HostProbe[], now: Date, stateRoot: string, ports: Ports, ledgerPath?: string,
): number {
  const answers = probes;
  // An answered but unmeasurable command neither starts the host outage clock nor votes for an HQ outage.
  probes = probes.filter(p => !p.commandFailure);
  const { network: policy, freshness } = liveAvailabilityPolicy();
  if (!policy) return writeHostFacts(probes, now, ledgerPath);
  const path = hqNetworkStatePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const scan = ports.hosts && freshness ? scanFacts(ports.hosts, answers, now, freshness, ports) : null;
  const release = acquireLockSync(`${path}.lock`, { staleMs: 60_000, breakDeadHolder: true });
  try {
    if (!scan || !freshness) return reconcileNetwork(probes, now, ports, path, policy, ledgerPath);
    const { active, conditions, reachable, count, extra } = scan;
    let failure: string | null = null;
    const written = reconcileNetwork(probes, now, { ...ports, checkHq: url => {
      const check = ports.checkHq(url);
      failure = typeof check === 'string' ? check : check?.failure ?? check?.reason ?? null;
      return check;
    } }, path, policy, ledgerPath, extra);
    const file = `${dirname(path)}/facts-freshness.json`;
    const at = now.toISOString();
    let prev: { lastWrite?: string; started?: string; incident?: string; sent?: boolean } = {};
    try { prev = JSON.parse(readFileSync(file, 'utf8')); } catch { /* bootstrap from registry */ }
    const latest = active.map(h => h.factsAt).filter((s): s is string => !!s && Number.isFinite(Date.parse(s)))
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    const last = [prev.lastWrite, latest].filter((s): s is string => !!s && Number.isFinite(Date.parse(s)))
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    const started = prev.started ?? at;
    const silent = (now.getTime() - Date.parse(last ?? started)) / 60_000 >= factsSlaMin(stateRoot);
    const stalled = active.length > 0 && (silent || count > freshness.staleShare * reachable.length);
    const incident = stalled ? prev.incident ?? at : undefined;
    let sent = stalled && prev.sent === true;
    if (incident && !sent) {
      const cause = failure ?? (hqNetworkDegraded(stateRoot) ? 'HQ network hold' :
        written ? 'delayed lease sweep or incomplete probe coverage' : 'lease probes or ledger writes stalled');
      sent = ports.card(`guardian-facts-stall:${incident}`,
        `Guardian facts stalled. Last successful facts write ${last ?? 'unknown'}. ${count}/${reachable.length} reachable hosts stale. Suspected cause: ${cause}. Inspect the lease pulse and HQ network.`) !== null;
    }
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ at, started, lastWrite: written ? at : last, conditions, incident, sent }));
    renameSync(temp, file);
    return written;
  }
  finally { release(); }
}

function reconcileNetwork(
  probes: readonly HostProbe[], now: Date, ports: Ports, path: string,
  policy: NetworkAvailabilityPolicy, ledgerPath?: string, extra: HostProbe[] = [],
): number {
  let previous: { since: string | null; cardSent?: boolean } = { since: null };
  try { previous = JSON.parse(readFileSync(path, 'utf8')); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const save = (next: typeof previous) => {
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(next));
    renameSync(temp, path);
  };
  // 12-08 16:20 KST: ~28 preempted/retired spot rows stayed in the probe set → 28/34 «failed» → a false hold froze every host's load
  // (room 1 per host · pregate 5 running with 43 queued). Only hosts that were in the pool can show a common-mode loss.
  const spotHosts = new Set(ports.hosts?.filter(h => h.preemptible === true).map(h => h.host));
  const counted = probes.filter(p => !p.factsOnly && !ports.outBefore?.(p.host) && !spotHosts.has(p.host) && !ports.transientPeer?.(p.host));
  const failed = counted.filter(p => !p.reachable).length;
  const check = ports.checkHq(policy.hqProbeUrl);
  const hqFailure = typeof check === 'string' ? check : check?.failure ?? null;
  const inconclusive = check !== null && typeof check === 'object';
  if (inconclusive) ports.publish('hq-network-probe-error', { ...check, at: now.toISOString() });
  const hold = hqFailure !== null || (counted.length > 0 && failed / counted.length >= policy.commonFailureFraction)
    || ((inconclusive || counted.length === 0) && previous.since !== null);
  if (!hold) {
    probes = [...probes, ...extra];
    if (previous.since === null) return writeHostFacts(probes, now, ledgerPath);
    let written: number;
    try { written = writeHostFacts(probes, now, ledgerPath, true); }
    catch { return 0; } // The writer logs the error. Keep the incident open for the next pulse.
    save({ since: null });
    ports.publish('hq-network-cleared', { since: previous.since, at: now.toISOString() });
    return written;
  }

  // Hold the pool by skipping host-row writes, including those for probes that answered.
  const before = ports.poolSize();
  const since = previous.since ?? now.toISOString();
  if (previous.since === null) {
    save({ since });
    ports.publish('hq-network-degraded', { since, failed, total: counted.length, hqFailure, poolSize: before });
  }
  const after = ports.poolSize();
  if (before !== after) ports.publish('hq-network-pool-changed', { before, after, since });
  const minutes = (now.getTime() - Date.parse(since)) / 60_000;
  if (!previous.cardSent && minutes > policy.maxDegradedMin) {
    const sent = ports.card(`hq-network-degraded:${since}`,
      `HQ network has been degraded for ${Math.floor(minutes)} minutes. Guardian is holding the last host health. Check HQ DNS, upstream connectivity and tailnet status.`);
    if (sent !== null) save({ since, cardSent: true });
  }
  return 0;
}

/** A bounded HTTPS check covers HQ DNS and upstream reachability. */
export function checkHqNetwork(url: string, tailnetError = liveTailnetProbeError(),
  https = (target: string): { status: number | null; error?: Error } =>
    spawnSync('curl', ['--silent', '--head', '--output', '/dev/null', '--max-time', '5', target], { timeout: 6_000 }),
): HqCheck {
  const result = https(url);
  if (!result.error && result.status === 0) return tailnetError;
  // curl DNS, connect and transfer timeout are reachability evidence. A broken local CLI isn't.
  if (!result.error && [5, 6, 7, 28].includes(result.status ?? -1)) {
    const failure = `HQ HTTPS probe failed (${result.status})`;
    return tailnetError ? { ...tailnetError, failure } : failure;
  }
  return tailnetError ?? { probe: 'https', reason: (result.error as NodeJS.ErrnoException)?.code ?? `exit ${result.status}`, bytes: 0 };
}

export function liveHostAvailabilityPulse(probes: readonly HostProbe[], now: Date, root: string, card: Ports['card']): number {
  return runHostAvailabilityPulse(probes, now, root, {
    hosts: resourceFacts({ fresh: true }).hosts,
    checkHq: checkHqNetwork,
    transientPeer: liveTransientPeer,
    poolSize: () => hostsFor('pregate', { facts: resourceFacts({ fresh: true }), probe: host => ({
      host, reachable: false, load1: null, ncpu: null,
    }) }).length,
    publish: (event, data) => { debug.log('guardian.lease', event, data, { level: 'info' }); },
    card,
    outBefore: (() => {
      let out: Set<string> | null = null;
      return (host: string) => {
        if (!out) { try { out = new Set(resourceFacts().hosts.filter(h => h.health === 'unhealthy').map(h => h.host)); } catch { out = new Set(); } }
        return out.has(host);
      };
    })(),
  });
}
