import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

// FLEET-HARVEST-ROUTE-1 (#46007, 1c7991ecc709): rolling daily gate, independent of the fed display window.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Policy = {
  route: { fleet_ttl_min: number };
  kpi: { ledger: string };
  promotion: { window_days: number; retire_after_zero_safety_net_days: number; draft_dwell_p50_max_min: number;
    double_boarding_max: number; lost_max: number };
};
type Row = { at: string; event: string; harvester: 'shell' | 'fleet'; pr: number; granted?: boolean; dwellMin?: number };
const actions = new Set(['ready', 'repair', 'pregate', 'pregate-new-head', 'closed']);

function summarize(rows: Row[], from: number, to: number, policy: Policy) {
  const past = rows.filter(r => Date.parse(r.at) < to);
  const recent = past.filter(r => Date.parse(r.at) >= from);
  function one(by: Row['harvester']) {
    const mine = recent.filter(r => r.harvester === by);
    const picked = new Set(mine.filter(r => actions.has(r.event) ||
      (r.granted && (r.event === 'claim' || r.event === 'safety-net'))).map(r => r.pr)).size;
    const landed = new Set(mine.filter(r => r.event === 'landed').map(r => r.pr)).size;
    const dwell = mine.flatMap(r => r.event === 'ready' && typeof r.dwellMin === 'number' ? [r.dwellMin] : []).sort((a, b) => a - b);
    const mid = Math.floor(dwell.length / 2);
    const p50 = dwell.length ? (dwell[mid]! + dwell[Math.floor((dwell.length - 1) / 2)]!) / 2 : null;
    return { picked, rate: picked ? landed / picked : null, p50, safetyNet: mine.some(r => r.event === 'safety-net' && r.granted) };
  }
  // A previous ready or an unresolved envelope can predate the display window.
  const ready = { shell: new Set<number>(), fleet: new Set<number>() };
  const envelopes = new Set<number>();
  const handled = new Set<number>();
  for (const r of past) {
    if (r.event === 'ready') ready[r.harvester].add(r.pr);
    if (r.event === 'envelope' && Date.parse(r.at) <= to - policy.route.fleet_ttl_min * 60_000) envelopes.add(r.pr);
    if (['ready', 'landed', 'repair', 'closed', 'safety-net'].includes(r.event)) handled.add(r.pr);
  }
  const doubleBoarding = new Set(recent.filter(r => r.event === 'ready' && ready.shell.has(r.pr) && ready.fleet.has(r.pr)).map(r => r.pr)).size;
  const lost = [...envelopes].filter(pr => !handled.has(pr)).length;
  return { shell: one('shell'), fleet: one('fleet'), doubleBoarding, lost };
}

function stage(rows: Row[], now: number, policy: Policy) {
  const gate = policy.promotion;
  let consecutive = 0, promoted = false, zeroPicks = 0;
  for (let i = 2 * gate.window_days + gate.retire_after_zero_safety_net_days - 1; i >= 0; i--) {
    const end = now - i * DAY;
    const { shell, fleet, doubleBoarding, lost } = summarize(rows, end - DAY, end, policy);
    if (fleet.rate === null || fleet.p50 === null || fleet.p50 > gate.draft_dwell_p50_max_min ||
        doubleBoarding > gate.double_boarding_max || lost > gate.lost_max) {
      consecutive = zeroPicks = 0;
      promoted = false;
      continue;
    }
    consecutive = shell.rate !== null && fleet.rate >= shell.rate ? consecutive + 1 : 0;
    if (consecutive >= gate.window_days) {
      promoted = true;
      zeroPicks = 0;
    } else if (promoted) zeroPicks = shell.safetyNet ? 0 : zeroPicks + 1;
  }
  return !promoted ? 'both-live' : zeroPicks >= gate.retire_after_zero_safety_net_days ? 'shell-retire-ready' : 'shell-safety-net-only';
}

export function harvestKpiLine(root: string, now: number, hours: number): string {
  let policy: Policy;
  try {
    policy = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/fleet-harvest-route.yaml'), 'utf8'));
    if (!policy?.route || !policy.promotion || !policy.kpi?.ledger) throw new Error('missing harvest policy');
  } catch { return 'fleet harvest: UNMEASURED (policy unavailable)'; }
  const rows: Row[] = [];
  try {
    for (const line of readFileSync(join(root, policy.kpi.ledger), 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line) as Row;
        if ((r?.harvester === 'fleet' || r?.harvester === 'shell') && Number.isSafeInteger(r.pr) && Number.isFinite(Date.parse(r.at))) rows.push(r);
      } catch { /* skip a torn append */ }
    }
  } catch { return 'fleet harvest: UNMEASURED (ledger unavailable)'; }
  if (!rows.length) return 'fleet harvest: UNMEASURED (no samples)';
  const k = summarize(rows, now - hours * HOUR, now + 1, policy);
  const format = (name: Row['harvester']) => {
    const { picked, rate, p50 } = k[name];
    return `${name} picked=${picked} landing=${rate === null ? 'n/a' : Math.round(rate * 100) + '%'} draft-p50=${p50 === null ? 'n/a' : p50 + 'm'}`;
  };
  return `fleet harvest: ${format('shell')} · ${format('fleet')} · double-boarding=${k.doubleBoarding} loss=${k.lost} gate=${stage(rows, now, policy)}`;
}
