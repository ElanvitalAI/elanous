import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openTriggerRegistry, listTriggers, requestFire } from '../../loops/trigger-registry.js';
import { landingFreezeFault } from '../../release-loop/landing-freeze.js';
import { foldedWindows } from '../../loops/trigger-ledger-read.js';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { opsNumber } from '../ops-values/reader.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { throughput } from '../fleet-conductor/fleet-lead.js';
import type { Ledger } from '../fleet-conductor/graph-nodes.js';
import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';
import { watchHealPolicy } from './heal.js';

const minute = 60_000, hour = 60 * minute;
const home = (root: string) => join(root, 'loop-agents/fed-auditor/catch');
const policy = (root: string, key: string) => opsNumber('director-catch.yaml#' + key, root);
type Numbers = Record<string, number | null>;
export type Inventory = readonly Pick<OpenPrRecord, 'number' | 'headRefOid' | 'updatedAt'>[];
type TriageHold = { count: number; until: number; open_prs: number | null; idle_2h_prs: number | null; new_untriaged_prs: number | null; inventory?: string[] };
type Reading = { at: number; fleetSince?: number; numbers: Numbers; waited_long: string[]; fired: Record<string, number>; triageHold?: TriageHold };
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

/** What the triage writes when it did something for a PR: kept, failed and put-off rows are no work done. */
const SORTED = new Set(['readied', 'closed', 'refreshed', 'launched', 'mailed', 'dispatched', 'judged-keep', 'judged-rework']);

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
  const freezeFault = landingFreezeFault();
  if (freezeFault) hit('Landing freeze unreadable', 'landing-freeze', freezeFault);
  const numbers: Numbers = { open_prs: snapshot?.count ?? null, open_prs_decrease_per_h: decrease,
    idle_2h_prs: null, new_untriaged_prs: null, placed_per_30m: null, outcome_fail_ratio_1h: null,
    done_1h: null, failed_1h: null, canary_pass_ratio: null, stale_owned_cells: null, loop_windows_folded_30m: null };
  const prs = snapshot?.prs;
  if (prs) {
    const path = join(root,'land-graph/pr-triage.jsonl');
    const rows = (existsSync(path) ? readTailRows(path,p('tail_bytes')) : []).filter(r => !r.synthetic && Date.parse(String(r.at)) <= now);
    const seen = new Set(rows.filter(r => SORTED.has(String(r.state))).map(r => r.pr + '@' + r.head)); // a row that failed or was put off sorted nothing
    numbers.new_untriaged_prs = prs.filter(r => !seen.has(r.number + '@' + r.headRefOid)).length;
    // PR-TRIAGE-COUNT-FINISHES: 12-22 01:40 to 12-23 12:50 the triage was woken every hour, counted 44 of 1,101 PRs, said «nothing to do» and
    // acted on none. Waking it again is no answer: either it says it never reads them all, or it has PRs to sort and sorts none.
    const last = rows.filter(r => SORTED.has(String(r.state))).reduce((at, r) => Math.max(at, Date.parse(String(r.at))), 0), quiet = p('triage_silent_min') * minute;
    const stuck = prs.filter(r => !seen.has(r.number + '@' + r.headRefOid) && now - Date.parse(r.updatedAt ?? '') >= quiet).length;
    const triage = readJson<{ unanswered?: number; short_in_a_row?: number }>(join(root, 'land-graph/pr-triage.json'));
    const short = triage?.short_in_a_row ?? 0, silent = stuck > 0 && now - last >= quiet;
    if (short >= p('triage_short_runs') || silent) hit('PR triage does not finish', 'pr-triage',
      `${short} runs in a row left ${triage?.unanswered ?? 0} open PRs unread · ${stuck} waiting to be sorted · last one sorted ${last ? new Date(last).toISOString() : 'never'}`);
    if (prs.every(r => Date.parse(r.updatedAt ?? '') <= now))
      numbers.idle_2h_prs = prs.filter(r => now - Date.parse(r.updatedAt!) >= 2 * hour).length;
  }
  let triageHold = prior?.triageHold;
  if (snapshot?.count && ((decrease !== null && decrease < p('open_prs_decrease_per_h')) ||
      (numbers.idle_2h_prs ?? 0) > p('idle_2h_prs') || (numbers.new_untriaged_prs ?? 0) > p('new_untriaged_prs'))) {
    if (!(decrease !== null && -decrease > p('growth'))) active.push('PR inventory below target:open-prs');
    // Counts alone cannot distinguish stalled inventory from a replacement PR (or a new head).
    // An unread inventory cannot safely establish that no new work has arrived.
    const inventory = prs?.map(pr => `${pr.number}@${pr.headRefOid}`);
    const known = triageHold?.inventory && new Set(triageHold.inventory);
    const arrived = !inventory || !known || inventory.some(id => !known.has(id));
    const progressed = triageHold ? (
      arrived || (numbers.open_prs !== null && triageHold.open_prs !== null && numbers.open_prs < triageHold.open_prs) ||
      (numbers.idle_2h_prs !== null && triageHold.idle_2h_prs !== null && numbers.idle_2h_prs < triageHold.idle_2h_prs) ||
      (numbers.new_untriaged_prs !== null && triageHold.new_untriaged_prs !== null && numbers.new_untriaged_prs < triageHold.new_untriaged_prs)
    ) : false;
    if (triageHold && triageHold.until > 0 && now >= triageHold.until) triageHold = undefined;
    const held = triageHold !== undefined && triageHold.until > 0 && now < triageHold.until && !progressed;
    if (!held && now - (fired['pr-triage'] ?? -Infinity) >= hour) {
      writeJsonAtomic(join(home(root),'triage.json'), { at: now });
      wake('pr-triage', 'RECOVERY inventory breach', hour);
      const hp = watchHealPolicy();
      const count = triageHold && !progressed ? triageHold.count + 1 : 1;
      triageHold = {
        count,
        until: count >= hp.urgent_after ? now + hp.cause_window_h * hour : 0,
        open_prs: numbers.open_prs,
        idle_2h_prs: numbers.idle_2h_prs,
        new_untriaged_prs: numbers.new_untriaged_prs,
        inventory,
      };
    }
  } else {
    triageHold = undefined;
  }
  const folded = foldedWindows(root, new Date(now - hour / 2).toISOString());
  if (folded === null) missing.push('loop windows');
  else {
    numbers.loop_windows_folded_30m = folded.windows;
    if (folded.windows > p('loop_windows_folded_30m')) hit('Loop windows folded', 'loops', `${folded.windows} windows of ${folded.loops} loops found no free place in 30 min · most: ${folded.most}`);
  }
  const dir = join(root,'loop-agents/fleet-conductor');
  const ledger = readJson<Ledger>(join(dir,'ledger.json'));
  const cap = readJson<{at:string; capacity:{freeHosts:number}; unowned?: Record<string,string>; supply?:{read:boolean}; dedupUnread?:{why:string; reads:number}}>(join(dir,'candidates.json'));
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
    const unread = cap?.dedupUnread;
    if (unread && unread.reads >= p('main_log_unread_reads')) hit('Main log unreadable', 'fleet-main-log', `${unread.why} · ${unread.reads} reads in a row`);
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
  writeJsonAtomic(file, { at: now, fleetSince, numbers, waited_long, fired, ...(triageHold ? { triageHold } : {}) });
  if (waited_long.length && free && !wavePaused(root,ledger!,now)) {
    wake('fleet-conductor','DISPATCH stale cells',p('period_min') * minute);
    writeJsonAtomic(file, { at: now, fleetSince, numbers, waited_long, fired, ...(triageHold ? { triageHold } : {}) });
  }
  return { numbers, pending, active };
}
