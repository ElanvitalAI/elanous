import { isSpotFact } from '../resource-facts/spot-fact.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { canaryProbeHeld } from '../../worker/canary-probe-hold.js';
import { gp } from '../../guardian-agent/def.js';
import { hostsFor, resourceFacts, KNOB, resolveKnob } from '../resource-facts/index.js';
import type { HostFact } from '../resource-facts/types.js';
import { matchesHand, validHost, type HandSpawnPolicy } from './index.js';
import type { SpawnDeps, SpawnOptions, SpawnResult } from './live.js';

type Cap = HandSpawnPolicy['hostCap'];
type Pane = { host: string; seat: string; address?: string; pid?: number };
export const liveHosts = () => resourceFacts({ fresh: true }).hosts;
const gate = (f: HostFact) => f.roles.includes('gate') || !!f.tags?.includes('role:gate');

export function distinctPanes<T extends Pane>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  return rows.filter(p => {
    if (!p.address) return true;
    const key = JSON.stringify([p.host, p.address]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function rankHands(hosts: readonly string[], facts: readonly HostFact[], panes: readonly Pane[], cap: Cap, now: number) {
  const limit = gp('host_load_per_cpu_max');
  const refused: string[] = [];
  const ranked = hosts.flatMap(host => {
    const no = (why: string) => { refused.push(host + ' · ' + why); return []; };
    if (!validHost(host)) return no('not a host name');
    const f = facts.find(row => row.host === host);
    const age = now - Date.parse(f?.loadAt ?? '');
    if (!f?.ncpu || !Number.isFinite(f.ncpu) || f.ncpu < 1 || f.load1 == null || !Number.isFinite(f.load1) || f.load1 < 0 || !(age >= 0 && age <= cap.maxAgeMs))
      return no('missing or stale GUARDIAN load facts');
    const load = f.load1 / f.ncpu;
    const line = resolveKnob(f, KNOB.loadLine, limit).value;
    if (load > line) return no(`load/core ${load.toFixed(2)} > ${line}`);
    const reserved = gate(f) ? cap.gateReserve : 0;
    const perCore = gate(f) ? Math.min(1 - reserved, cap.perCore) : cap.perCore;
    const max = Math.min(cap.hosts[host]?.max ?? cap.max, cap.max, Math.floor(f.ncpu * perCore));
    const count = panes.filter(p => p.host === host && matchesHand(p.seat, cap.match)).length;
    const why = `${gate(f) ? 'gate reserve ' + reserved : 'non-gate'} · load/core ${load.toFixed(2)} · hands ${count}+1/${max}`;
    if (count + 1 > max) return no(why);
    return [{ host, max, why, load, count, gate: gate(f), perCore }];
  }).sort((a, b) => Number(a.gate) - Number(b.gate) || a.load - b.load || a.count - b.count);
  return { ranked, refused };
}

export function handCandidates(facts: readonly HostFact[], requested?: string, stateRoot = effectiveInstanceRoot()) {
  const hosts = facts.filter(f => f.source === 'ledger' && !f.hq && (!requested || f.host === requested));
  const refused: string[] = [];
  const eligible = hostsFor('hand-placement', {
    facts: { hosts },
    onIneligible: ({ host, fact, why }) => {
      if (requested || fact.roles.includes('hand') || fact.tags?.includes('role:hand')) refused.push(host + ' · ' + why);
    },
  });
  if (requested && !hosts.length) refused.push(requested + (facts.some(f => f.host === requested && f.hq)
    ? ' · HQ is reserved' : ' · not active in the world ledger'));
  // A capacity override cannot substitute for the spot image proof and lease grant.
  return { eligible: eligible.filter(host => {
    if (canaryProbeHeld(stateRoot, host)) { refused.push(host + ' · canary probe hold'); return false; }
    const fact = hosts.find(f => f.host === host)!;
    if (!isSpotFact(fact) || fact.roles.includes('hand')) return true;
    refused.push(host + ' · missing ledger hand role');
    return false;
  }), refused };
}

export async function placeSpawn(opts: SpawnOptions, policy: HandSpawnPolicy, facts: readonly HostFact[],
  deps: Pick<SpawnDeps, 'panes' | 'now'>, open: (opts: SpawnOptions, policy: HandSpawnPolicy) => Promise<SpawnResult>): Promise<SpawnResult> {
  const { eligible, refused } = handCandidates(facts, opts.host);
  const panes = eligible.length ? await deps.panes() : [];
  const { ranked, refused: capacity } = rankHands(eligible, facts, distinctPanes(panes ?? []), policy.hostCap, deps.now());
  refused.push(...capacity);
  if (panes) for (const { host, max, why, perCore } of ranked) {
    // Carry the reserve through the second pane census and memory check after SSH.
    const hostCap = { ...policy.hostCap, perCore, hosts: { ...policy.hostCap.hosts, [host]: { max } } };
    const result = await open({ ...opts, host, spot: isSpotFact(facts.find(f => f.host === host)!) }, { ...policy, hostCap });
    if (!opts.host && result.outcome === 'refused' && !result.address) { refused.push(result.line); continue; }
    return { ...result, line: result.line + ' · ' + why };
  }
  const why = !panes ? 'live els panes unavailable' : refused.join(' | ') || 'no eligible hand host in the world ledger';
  return { host: opts.host, model: opts.model, outcome: 'refused', steps: [], notes: [], refusals: [why], line: 'refused · ' + why };
}

// Sum each process once, including TUI children of a login shell. Missing roots break continuity.
function handCpu(rows: readonly Pane[], ps: string): number | null {
  const processes = new Map<number, { parent: number; cpu: number }>();
  for (const line of ps.split('\n')) {
    const [pid, parent, cpu] = line.trim().split(/\s+/u).map(Number);
    if (pid && parent != null && cpu != null && Number.isFinite(cpu)) processes.set(pid, { parent, cpu });
  }
  const roots = new Set<number>();
  for (const p of rows) {
    if (!p.pid || !processes.has(p.pid)) return null;
    roots.add(p.pid);
  }
  let total = 0;
  for (const [pid, row] of processes) {
    const seen = new Set<number>();
    let id = pid;
    while (id && !seen.has(id)) {
      if (roots.has(id)) { total += row.cpu; break; }
      seen.add(id);
      id = processes.get(id)?.parent ?? 0;
    }
  }
  return total;
}

export interface Pressure { host: string; share: number | null; since: number | null; at: number }
export function observePlacement(panes: readonly Pane[] | null, facts: readonly HostFact[], cap: Cap, now: number,
  previous: readonly Pressure[], ps: (host: string) => string) {
  const hands = distinctPanes(panes ?? []).filter(p => matchesHand(p.seat, cap.match));
  const bySeat = new Map<string, string[]>();
  for (const p of hands) {
    const addresses = bySeat.get(p.seat) ?? [];
    addresses.push(p.address ?? p.host);
    bySeat.set(p.seat, addresses);
  }
  const duplicates = [...bySeat].filter(([, a]) => a.length > 1).map(([seat, a]) => `${seat} has ${a.length} live panes (${a.join(', ')})`);
  const pressure: Pressure[] = [];
  const proposals = [];
  for (const f of facts.filter(gate)) {
    const rows = hands.filter(p => p.host === f.host);
    if (!rows.length || !f.ncpu) continue;
    const cpu = handCpu(rows, ps(f.host));
    const share = cpu === null ? null : cpu / (100 * f.ncpu);
    const prev = previous.find(p => p.host === f.host && p.at <= now && now - p.at <= cap.maxAgeMs);
    const since = share !== null && share > 1 - cap.gateReserve ? prev?.since ?? now : null;
    pressure.push({ host: f.host, share, since, at: now });
    if (since !== null && now - since >= cap.breachMs)
      proposals.push({ owner: 'GUARDIAN', kind: 'gate-reserve-breach', host: f.host, share, since,
        seats: [...new Set(rows.map(p => p.seat))], action: 'Stop hands at the turn boundary and spawn on another host.' });
  }
  return { duplicates, pressure, proposals };
}
