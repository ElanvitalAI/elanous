// One read-only guardian snapshot per dispatch pass. Callers supply job-specific
// constraints (capabilities, exclusions, credentials) and the legacy fallback order.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { hostSlots, parseLandChecksPolicy, memFloorGb, reserveKindOf } from '../../land-graph/land-checks-remote.js';
import { busyWhy, capacityPolicyPath, parseCapacityPolicy } from '../resource-facts/capacity.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { eligibility, newWorkHold, type RoutePurpose } from '../resource-facts/route.js';
import { liveHostSlots } from '../stage-slots/live.js';
import { fileDeskStore } from './index.js';
import { deskRoot } from './paths.js';

type Candidate = { host: string; tags?: readonly string[]; free?: number; spent?: number; route?: RoutePurpose };
type Request = {
  key?: string;
  skipped?: Record<string, string>;
  expressHost?: string;
  kind: string;
  purpose: RoutePurpose;
  candidates: Candidate[];
  need?: number;
  allows?: (tags?: readonly string[]) => boolean;
};
type Score = { host: string; score: number; free: number; ageMs: number; load: number; memAvailGb: number };

function snapshot(now: number) {
  const facts = resourceFacts({ now: new Date(now), fresh: true });
  if (!facts.hosts.some(h => h.loadAt != null || h.load1 != null)) return null;
  const text = readFileSync(capacityPolicyPath(), 'utf8');
  const policy = parseCapacityPolicy(text);
  const weights = parse(text).placement;
  const weight = (v: number) => {
    if (!Number.isFinite(v)) throw new Error('Invalid placement weight');
    return Math.min(1, Math.max(0, v));
  };
  const slots = parseLandChecksPolicy(text).slots;
  if (!slots) throw new Error('Missing slot policy');
  return { facts, policy, slots, ...liveHostSlots(now),
    load: weight(weights.load), memory: weight(weights.memory), room: weight(weights.slots) };
}

export function gatePlacement(now = Date.now(), store?: { event(row: Record<string, unknown>): void }) {
  let view: ReturnType<typeof snapshot> | undefined;
  return ({ kind, key, purpose, candidates, allows, need = 1, skipped: excluded, expressHost }: Request): string[] => {
    const top: Score[] = [];
    const skipped: Record<string, string> = { ...excluded };
    if (view === undefined) {
      try { view = snapshot(now); } catch (error) {
        console.warn('Gate placement snapshot unavailable', error);
        view = null;
      }
    }
    if (view) {
      const { facts, slots, policy, capOf, activeOf } = view;
      for (const c of candidates) {
        const host = c.host;
        const f = facts.hosts.find(h => h.host === host);
        if (!f || (allows && !allows(f.tags)) || f.hq || !eligibility(f, c.route ?? purpose).ok || newWorkHold(host, facts)) { skipped[host] = 'ineligible'; continue; }
        const ageMs = now - Date.parse(f.loadAt ?? '');
        if (!(ageMs >= 0 && ageMs <= policy.maxFactAgeMin * 60_000)) { skipped[host] = 'stale or missing facts'; continue; }
        if (!f.ncpu || f.ncpu < 0 || f.load1 == null || f.load1 < 0 || f.memAvailGb == null) { skipped[host] = 'incomplete facts'; continue; }
        const busy = busyWhy(f, policy);
        if (busy) { skipped[host] = busy; continue; }
        const load = f.load1 / f.ncpu;
        const check = kind === 'isolation' ? 'isolation' : 'tsc';
        const floor = purpose === 'review' || purpose === 'test-run' ? policy.minMemAvailGb ?? 0
          : memFloorGb(check, hostSlots(slots, f), reserveKindOf(f));
        if (f.memAvailGb < floor) { skipped[host] = 'below RAM floor'; continue; }
        const ramSlots = Math.floor((f.memAvailGb - floor) / slots.memGb[check]) + 1;
        // Desk room already debits earlier launches in the pass. The snapshot has not seen them yet.
        const room = Math.min((capOf(host) ?? f.ncpu) - activeOf(host), ramSlots) - (c.spent ?? 0);
        const free = Math.min(c.free ?? Infinity, room);
        if (free < need) { skipped[host] = 'no free slots'; continue; }
        const score = view.load * load + view.memory * floor / Math.max(1, f.memAvailGb) + view.room / free;
        top.push({ host, score, free, ageMs, load, memAvailGb: f.memAvailGb });
      }
      top.sort((a, b) => Number(b.host === expressHost) - Number(a.host === expressHost)
        || a.score - b.score || a.host.localeCompare(b.host));
    }
    const order = (view ? top : candidates.filter(c => !allows || allows(c.tags))).map(c => c.host);
    const why = !view && !order.length && allows ? 'queued, no eligible guardian capacity'
      : !view ? 'facts unavailable, fallback order'
      : expressHost && order[0] === expressHost ? 'express slot available'
      : order.length ? 'lowest weighted load' : 'queued, no eligible capacity';
    try {
      (store ?? fileDeskStore(deskRoot(effectiveInstanceRoot()))).event({
        ev: 'placement', kind, key, chosen: order[0] ?? null, top: top.slice(0, 3), why, skipped,
      });
    } catch (error) { console.warn('Gate placement event unavailable', error); }
    return order;
  };
}
