import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

import { dailySummaries, parseHarvestRoutePolicy, promotionVerdict, summarizeHarvest, type HarvestRow, type HarvestRoutePolicy } from '../kit/fleet-harvest-route/index.js';

const HOUR = 3_600_000;
export function harvestKpiLine(root: string, now: number, hours: number): string {
  let policy: HarvestRoutePolicy;
  try {
    policy = parseHarvestRoutePolicy(parse(readFileSync(join(import.meta.dir, '../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
  } catch { return 'fleet harvest: UNMEASURED (policy unavailable)'; }
  const rows: HarvestRow[] = [];
  try {
    for (const line of readFileSync(join(root, policy.kpiLedger), 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line) as HarvestRow;
        if ((r?.harvester === 'fleet' || r?.harvester === 'shell') && Number.isSafeInteger(r.pr) && Number.isFinite(Date.parse(r.at))) rows.push(r);
      } catch { /* skip a torn append */ }
    }
  } catch { return 'fleet harvest: UNMEASURED (ledger unavailable)'; }
  if (!rows.length) return 'fleet harvest: UNMEASURED (no samples)';
  const k = summarizeHarvest(rows, now - hours * HOUR, now + 1, policy.fleetTtlMin);
  const days = dailySummaries(rows, now, policy.promotion.windowDays * 2 + policy.promotion.retireAfterZeroSafetyNetDays, policy);
  const format = (name: HarvestRow['harvester']) => {
    const { picked, landRate: rate, dwellP50Min: p50 } = k[name];
    return `${name} picked=${picked} landing=${rate === null ? 'n/a' : Math.round(rate * 100) + '%'} draft-p50=${p50 === null ? 'n/a' : p50 + 'm'}`;
  };
  return `fleet harvest: ${format('shell')} · ${format('fleet')} · double-boarding=${k.doubleBoarding} loss=${k.lost} gate=${promotionVerdict(days, policy).stage}`;
}
