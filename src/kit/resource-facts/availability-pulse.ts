import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { debug } from '../../debug/log.js';
import { hqNetworkStatePath, liveAvailabilityPolicy, liveTailnetSelfFailure, type NetworkAvailabilityPolicy } from './availability.js';
import { hostsFor } from './route.js';
import { resourceFacts } from './facts.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { pulseProbeHosts } from './sweep-hosts.js';
import type { HostFact } from './types.js';
import { probeHost, writeHostFacts, type HostProbe, type ProbeDeps } from '../../guardian-agent/hosts.js';

export function probeLeaseHosts(facts: readonly HostFact[], deps: ProbeDeps = {}): HostProbe[] {
  const windows = new Set(facts.filter(f => f.tags?.some(t => t === 'os:windows' || t === 'platform:windows')).map(f => f.host));
  return pulseProbeHosts(facts).map(host => probeHost(host, { ...deps, windows: windows.has(host) }));
}

interface Ports {
  checkHq(url: string): string | null;
  poolSize(): number;
  publish(event: string, data: Record<string, unknown>): void;
  card(key: string, body: string): number | null;
  /** HQ-NET-HOLD-DENOMINATOR: hosts already out of routing before this pulse (declared off · unanswered past unreachable_after_min).
   *  Their silence is old news, not a common-mode outage — they stay out of the failure fraction. Absent = every probe counts. */
  outBefore?(host: string): boolean;
}

/** The Guardian pulse owns this state. HQ outages suspend host observations across process restarts. */
export function runHostAvailabilityPulse(
  probes: readonly HostProbe[], now: Date, stateRoot: string, ports: Ports, ledgerPath?: string,
): number {
  // An answered but unmeasurable command neither starts the host outage clock nor votes for an HQ outage.
  probes = probes.filter(p => !p.commandFailure);
  const policy = liveAvailabilityPolicy().network;
  if (!policy) return writeHostFacts(probes, now, ledgerPath);
  const path = hqNetworkStatePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const release = acquireLockSync(`${path}.lock`, { staleMs: 60_000, breakDeadHolder: true });
  try { return reconcileNetwork(probes, now, ports, path, policy, ledgerPath); }
  finally { release(); }
}

function reconcileNetwork(
  probes: readonly HostProbe[], now: Date, ports: Ports, path: string,
  policy: NetworkAvailabilityPolicy, ledgerPath?: string,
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
  const counted = ports.outBefore ? probes.filter(p => !ports.outBefore!(p.host)) : probes;
  const failed = counted.filter(p => !p.reachable || p.load1 === null || !p.ncpu).length;
  const hqFailure = ports.checkHq(policy.hqProbeUrl);
  const hold = hqFailure !== null || (counted.length === 0
    ? previous.since !== null
    : failed / counted.length >= policy.commonFailureFraction);
  if (!hold) {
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
    ports.publish('hq-network-degraded', { since, failed, total: probes.length, hqFailure, poolSize: before });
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
export function checkHqNetwork(url: string): string | null {
  const tailnetFailure = liveTailnetSelfFailure();
  if (tailnetFailure !== null) return tailnetFailure;
  const result = spawnSync('curl', ['--silent', '--head', '--output', '/dev/null', '--max-time', '5', url], { timeout: 6_000 });
  return result.status === 0 ? null : `HQ HTTPS probe failed (${result.status ?? (result.error as NodeJS.ErrnoException | undefined)?.code ?? 'unknown'})`;
}

export function liveHostAvailabilityPulse(probes: readonly HostProbe[], now: Date, root: string, card: Ports['card']): number {
  return runHostAvailabilityPulse(probes, now, root, {
    checkHq: checkHqNetwork,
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
