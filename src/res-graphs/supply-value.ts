import { appendFileSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { liveReadinessGate, readinessBlocks, readinessCurrent } from '../kit/host-readiness/index.js';
import { valuePolicy } from '../kit/resource-facts/supply-value.js';
import type { HostFact, HostRole } from '../kit/resource-facts/types.js';
import type { SpotDeps, SpotFleet } from './spot-workers.js';

export type Bridge = { host: string; eta: string; expiry: string; role: HostRole };
const lanes = { gate: 'pregate', 'test-shard': 'tsc', hand: 'ta-launch', review: 'review', test: 'test-run', burst: 'burst' };
export function bundle(stage?: string): HostRole {
  switch (stage) {
    case 'warm/B-FLEET': case 'impl': return 'hand';
    case 'warm/B-REVIEW': case 'review': case 'judge': return 'review';
    case 'warm/B-SHARD': case 'land': case 'tsc': case 'ratchet': return 'test-shard';
    default: return 'gate';
  }
}

const record = (root: string, host: string) => join(root, 'machine-lifecycle', encodeURIComponent(host) + '.heal.json');
export function healing(root: string, host: string, action: 'capability-restore' | 'replacement', eta: Date) {
  mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
  const path = record(root, host);
  writeFileSync(path, JSON.stringify({ host, action, eta }));
  return () => rmSync(path, { force: true });
}

export function ready(h: HostFact, role: HostRole, now: number) {
  const g = liveReadinessGate(now), row = readinessCurrent(h);
  return h.health === 'healthy' && (!h.registryHealth || h.registryHealth === 'ready') && row?.verdict === 'ready'
    && row.passed?.includes('base') && Date.parse(row.at) <= now && g.contract && g.policy
    && !readinessBlocks(h, lanes[role], g.policy, g.done, g.contract, now);
}

export function supply(d: SpotDeps, fleet: SpotFleet, role: HostRole, fixed: boolean, restart?: string) {
  const root = d.machineScale?.stateRoot ?? d.root, now = +d.now, p = valuePolicy(root);
  const all = d.machineScale?.world().hosts ?? [];
  const hosts = all.filter(h => !h.hq && h.roles.includes(role));
  const local = hosts.filter(h => !h.paid).map(h => {
    const age = now - Date.parse(h.loadAt ?? '');
    const load = h.ncpu && h.ncpu > 0 && h.load1 != null && h.load1 >= 0 && age >= 0 && age <= d.policy.launchWhen.maxFactAgeMin * 60_000
      ? h.load1 / h.ncpu : null;
    const stamp = Date.parse(readinessCurrent(h)?.at ?? '');
    const ttl = liveReadinessGate(now).contract?.lifecycle?.get('host')?.verdictMaxAgeS;
    const status = ready(h, role, now) ? load == null ? 'unknown' : load < p.low ? 'idle' : load > p.high ? 'over' : 'band'
      : h.registryHealth === 'sanitizing' || h.registryHealth === 'degraded' ? 'unavailable'
      : !ttl || !(stamp <= now && now - stamp <= ttl * 1000) || !h.readiness?.passed && h.readiness?.verdict === 'ready' ? 'unknown' : 'unavailable';
    return { host: h.host, load, status };
  });
  const active = fleet.workers.filter(w => !w.endedAt && w.market === 'on-demand');
  const count = new Set([...active, ...all.filter(h => h.host !== restart && h.paid && !h.hq && !h.preemptible && h.registryHealth !== 'retired')].map(h => h.host)).size;
  let bridge: Bridge | undefined;
  if (fixed) for (const h of hosts) {
    if (h.paid && !h.preemptible || ready(h, role, now) || active.some(w => w.bridge?.host === h.host)) continue;
    try {
      const r = h.registryHealth === 'sanitizing' && h.guardian?.restoreEta
        ? { host: h.host, action: 'capability-restore', eta: h.guardian.restoreEta }
        : JSON.parse(readFileSync(record(root, h.host), 'utf8'));
      if (r.host !== h.host || !['capability-restore', 'replacement'].includes(r.action) || !(Date.parse(r.eta) > now)) continue;
      bridge = { host: h.host, role, eta: r.eta, expiry: new Date(Date.parse(r.eta) + p.margin).toISOString() };
      break;
    } catch { /* Missing or incomplete HEAL claims authorize nothing. */ }
  }
  const deny = fixed && !bridge ? 'Missing active HEAL bridge' : fixed && count >= p.max ? 'Fixed VM limit'
    : local.some(h => h.status === 'idle' || h.status === 'unknown') ? 'Local capacity idle or unmeasured' : '';
  return { role, local, bridge, deny };
}

export function refuseFixed(d: SpotDeps, why: string) {
  d.raiseCard?.({ key: 'fixed-bridge', title: 'Fixed VM request held', category: 'budget', s: why,
    c: 'Paid capacity requires a timed HEAL bridge.', pendingQuestion: 'How should GUARDIAN cover demand?',
    options: ['Restore capacity', 'Wait'], recommend: 'Restore capacity', why });
}

export function recordSupply(d: SpotDeps, decision: ReturnType<typeof supply>, demand: unknown,
  tier: 'local' | 'spot' | 'fixed' | 'hold', why: string, host?: string) {
  const dir = join(d.machineScale?.stateRoot ?? d.root, 'supply-value');
  mkdirSync(dir, { recursive: true });
  const { role, local, bridge } = decision;
  const row = { at: d.now.toISOString(), by: 'GUARDIAN', bundle: role, demand, local, tier, host,
    justification: why, bridge: bridge ?? null, expiry: bridge?.expiry ?? null };
  appendFileSync(join(dir, 'decisions.jsonl'), JSON.stringify(row) + '\n');
}
