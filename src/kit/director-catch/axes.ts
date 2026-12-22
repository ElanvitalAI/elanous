import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openTriggerRegistry, listTriggers, requestFire } from '../../loops/trigger-registry.js';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { opsNumber } from '../ops-values/reader.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { throughput } from '../fleet-conductor/fleet-lead.js';
import type { Ledger } from '../fleet-conductor/graph-nodes.js';
import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';

const minute = 60_000, hour = 60 * minute;
const home = (root: string) => join(root, 'loop-agents/fed-auditor/catch');
const policy = (root: string, key: string) => opsNumber('director-catch.yaml#' + key, root);
type Numbers = Record<string, number | null>;
export type Inventory = readonly Pick<OpenPrRecord, 'number' | 'headRefOid' | 'updatedAt'>[];
type Reading = { at: number; fleetSince?: number; numbers: Numbers; waited_long: string[]; fired: Record<string, number> };
function latest(root: string, now: number) {
  const row = readJson<Reading>(join(home(root), 'numbers.json'));
  return row && now >= row.at && now - row.at <= policy(root,'period_min') * policy(root,'periods') * minute ? row : null;
}
export const watchNumbers = (root: string, now: number) => latest(root, now)?.numbers ?? null;
/** Goals the watch found waiting for over 2 h. No person sent them: an ask sent by hand carries askRunId. */
export const waitedLong = (dir: string, now: number) =>
  new Set(latest(join(dir,'../..'), now)?.waited_long);
export function wavePaused(root: string, l: Ledger, now: number) {
  const ratio = throughput(l, now).fleet_fail_ratio;
  return ratio !== null && ratio > policy(root, 'outcome_fail_ratio_1h');
}

export function observeAxes(root: string, now: number, snapshot: {count:number; prs?:Inventory} | null,
  decrease: number | null, p: (key:string) => number, hit: (line:string, ref:string, evidence:string) => void, missing:string[]) {
  const file = join(home(root), 'numbers.json');
  const prior = readJson<Reading>(file);
  const fired = { ...prior?.fired };
  const active: string[] = [];
  let pending = 0;
  function wake(graph: string, reason: string, interval: number) {
    if (now - (fired[graph] ?? -Infinity) < interval) return;
    const db = openTriggerRegistry(root);
    try {
      // Someone stopped this loop: that is a fact to show, not a message that failed to arrive (12-22: pr-triage was stopped for a
      // repair at 15:55 and every watch from 16:58 failed as «WATCH delivery pending»). A stopped loop is never started from here.
      const stage = listTriggers(db).find(r => r.graphId === graph)?.stage;
      if (stage === 'retired') missing.push(`${graph} (stopped)`);
      // no new row for a loop that exists: this minute already holds one, so the wake is there
      else if (requestFire(db, graph, new Date(now), reason) || stage) fired[graph] = now;
      else pending++;
    } finally { db.close(); }
  }
  const numbers: Numbers = { open_prs: snapshot?.count ?? null, open_prs_decrease_per_h: decrease,
    idle_2h_prs: null, new_untriaged_prs: null, placed_per_30m: null, outcome_fail_ratio_1h: null,
    done_1h: null, failed_1h: null, canary_pass_ratio: null, stale_owned_cells: null };
  const prs = snapshot?.prs;
  if (prs) {
    const path = join(root,'land-graph/pr-triage.jsonl');
    const seen = new Set((existsSync(path) ? readTailRows(path,p('tail_bytes')) : [])
      .filter(r => !r.synthetic && Date.parse(String(r.at)) <= now).map(r => r.pr + '@' + r.head));
    numbers.new_untriaged_prs = prs.filter(r => !seen.has(r.number + '@' + r.headRefOid)).length;
    if (prs.every(r => Date.parse(r.updatedAt ?? '') <= now))
      numbers.idle_2h_prs = prs.filter(r => now - Date.parse(r.updatedAt!) >= 2 * hour).length;
  }
  if (snapshot?.count && ((decrease !== null && decrease < p('open_prs_decrease_per_h')) ||
      (numbers.idle_2h_prs ?? 0) > p('idle_2h_prs') || (numbers.new_untriaged_prs ?? 0) > p('new_untriaged_prs'))) {
    if (!(decrease !== null && -decrease > p('growth'))) active.push('PR inventory below target:open-prs');
    if (now - (fired['pr-triage'] ?? -Infinity) >= hour) writeJsonAtomic(join(home(root),'triage.json'), { at: now });
    wake('pr-triage', 'RECOVERY inventory breach', hour);
  }
  const dir = join(root,'loop-agents/fleet-conductor');
  const ledger = readJson<Ledger>(join(dir,'ledger.json'));
  const cap = readJson<{at:string; capacity:{freeHosts:number}; unowned?: Record<string,string>; supply?:{read:boolean}}>(join(dir,'candidates.json'));
  const fresh = (at:number) => now >= at && now - at < hour / 2;
  const free = cap && fresh(Date.parse(cap.at)) ? cap.capacity?.freeHosts : undefined;
  if (free === undefined) missing.push('fleet-capacity');
  const lead = readJson<{at:number; canary_pass_ratio:number|null; canary_decided_open?:boolean}>(join(root,'loop-agents/fleet-lead/last-tick.json'));
  if (lead && fresh(lead.at) && lead.canary_pass_ratio != null) {
    numbers.canary_pass_ratio = lead.canary_pass_ratio;
    if (lead.canary_decided_open === true) numbers.canary_decided_open = 1;
    // An install opened by decision has had its alarm. The low ratio stays in the numbers and in the health file.
    if (lead.canary_pass_ratio < p('canary_pass_ratio') && lead.canary_decided_open !== true) hit('Fleet canary below target','fleet-canary',JSON.stringify(lead));
  } else missing.push('canary');
  const waited_long: string[] = [];
  let fleetSince: number | undefined;
  if (ledger?.goals && ledger.batches) {
    fleetSince = prior?.fleetSince ?? now;
    for (const batch of Object.values(ledger.batches)) {
      if (Date.parse(batch.at) < fleetSince) fleetSince = Date.parse(batch.at);
    }
    const health = throughput(ledger, now);
    numbers.done_1h = health.fleet_goals_done_per_hour;
    numbers.failed_1h = health.failed_1h;
    numbers.outcome_fail_ratio_1h = health.fleet_fail_ratio;
    numbers.placed_per_30m = Object.values(ledger.batches).filter(b => !b.adopted && b.state !== 'refused' && fresh(Date.parse(b.at)))
      .reduce((n,b) => n + b.goals.length, 0);
    const evidence = JSON.stringify({ ...numbers, free });
    if (health.fleet_fail_ratio !== null && health.fleet_fail_ratio > p('outcome_fail_ratio_1h')) hit('Fleet wave paused','fleet-outcomes',evidence);
    if (now - fleetSince >= hour / 2 && numbers.placed_per_30m < p('placed_per_30m'))
      hit('Fleet placement below target', free ? 'fleet-placement' : 'fleet-capacity', evidence);
    const stale = new Set(Object.values(ledger.goals).filter(g => !g.external && !g.askRunId &&
      ['verified','written','routed'].includes(g.status) && now - Date.parse(g.progressAt ?? g.at) >= 2 * hour).map(g => g.id));
    if (cap?.supply?.read && free !== undefined) for (const [id,at] of Object.entries(cap.unowned ?? {}))
      if (!ledger.goals[id] && now - Date.parse(at) >= 2 * hour) stale.add(id);
    if ((cap?.supply?.read && free !== undefined) || stale.size) numbers.stale_owned_cells = stale.size;
    if (stale.size > p('stale_owned_cells')) {
      waited_long.push(...stale);
      active.push('Stale cells awaiting dispatch:dispatch');
    }
  } else missing.push('fleet-ledger');
  writeJsonAtomic(file, { at: now, fleetSince, numbers, waited_long, fired });
  if (waited_long.length && free && !wavePaused(root,ledger!,now)) {
    wake('fleet-conductor','DISPATCH stale cells',p('period_min') * minute);
    writeJsonAtomic(file, { at: now, fleetSince, numbers, waited_long, fired });
  }
  return { numbers, pending, active };
}
