import { existsSync, mkdirSync, readFileSync, statSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { resRoot } from '../../res-graphs/burst.js';
import type { SpotFleet, SpotFacts } from '../../res-graphs/spot-workers.js';
import type { Ledger } from '../fleet-conductor/graph-nodes.js';
import { opsNumber } from '../ops-values/reader.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { busPost } from '../../op-context-bus/bus.js';

const hour = 3_600_000;
const read = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file,'utf8')); } catch { return null; } };
const value = (root: string, key: string) => opsNumber('fleet-spot-kpi.yaml#' + key, root);
const ratio = (a: number, b: number) => b ? a / b : null;
const terminal = new Set(['gone','failed','retired']);
/** FLEET-CANDIDATES-TRUTH (12-22): a goal run succeeds only with a usable PR. The ledger status `done` also covers goals closed because
 *  the board or main already had them: one hour read «22/0» while 1 of 9 harvested goals had a PR. Runs = goals of harvested and lost
 *  batches; a PR HQ opened from a host's branch after harvest counts for its run. A row without its count = the hour is unmeasured. */
export function goalRuns(events: readonly Record<string, unknown>[], lostGoals: number): { usable: number; ended: number } | null {
  let usable = 0, ended = lostGoals;
  for (const e of events) {
    if (e.kind === 'hq-shipped' && e.pr) usable++;
    if (e.kind !== 'batch-harvested') continue;
    if (!Number.isSafeInteger(e.goals) || !Number.isSafeInteger(e.usablePrs)) return null;
    usable += e.usablePrs as number; ended += e.goals as number;
  }
  return { usable, ended };
}
/** Existing ledgers only. Missing/stale snapshots cannot prove an empty queue or idle supply. */
export function jointKpi(root = elanousStateRoot(), now = Date.now(), res = resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot())) {
  const dir = join(root,'loop-agents/fleet-conductor'), spot = join(res,'spot-workers');
  const ledger = read<Ledger>(join(dir,'ledger.json')), fleet = read<SpotFleet>(join(spot,'fleet.json'));
  const facts = read<SpotFacts>(join(spot,'facts.json'));
  const age = value(root,'max_age_min') * 60_000, bytes = value(root,'tail_bytes');
  const fresh = (at: number) => now >= at && now-at <= age;
  const currentFleet = !!ledger && fresh(statSync(join(dir,'ledger.json')).mtimeMs);
  const currentSpot = !!fleet && !!facts && fresh(Date.parse(facts.at));
  function events(file: string) {
    if (!existsSync(file)) return null;
    const rows = readTailRows(file,bytes);
    // A bounded tail must cover the entire requested window before its counts are trusted.
    return { rows, truncated: statSync(file).size > bytes };
  }
  const fe = events(join(dir,'events.jsonl')), se = events(join(spot,'events.jsonl'));
  const goals = Object.values(ledger?.goals ?? {}), batches = Object.values(ledger?.batches ?? {});
  const workers = (fleet?.workers ?? []).filter(w => w.market === 'spot');
  const live = workers.filter(w => !terminal.has(w.state));
  const ready = live.filter(w => w.state === 'ready').length;
  const backlog = currentFleet ? goals.filter(g => ['routed','written','verified'].includes(g.status)).length : null;
  const busyJobs = batches.filter(b => b.state === 'placed' && live.some(w => w.host === b.host)).reduce((n,b) => n+b.goals.length,0);
  const idle = live.filter(w => w.state === 'ready' && (w.idleSince || w.zeroWorkSince)
    && !batches.some(b => b.host === w.host && b.state === 'placed') && !facts?.desk?.[w.host]).length;
  const idleRatio = currentSpot && currentFleet ? ratio(idle,live.length) : null;
  const counts: Record<string,number> = {};
  for (const w of workers) counts[w.provider + '/' + w.state] = (counts[w.provider + '/' + w.state] ?? 0)+1;
  const lead = read<{at:number;canary_pass_ratio:number|null}>(join(root,'loop-agents/fleet-lead/last-tick.json'));
  const canary = lead && fresh(lead.at) ? lead.canary_pass_ratio : null;
  const rows = [value(root,'short_hours'), value(root,'long_hours')].map(hours => {
    const since = now-hours*hour, within = (at: string | undefined) => Date.parse(at ?? '') > since && Date.parse(at ?? '') <= now;
    const covered = (e: typeof fe) => e && (!e.truncated || Date.parse(String(e.rows[0]?.ts)) <= since);
    const ev = fe?.rows.filter(e => within(String(e.ts))) ?? [];
    const placed = ev.filter(e => e.kind === 'placed');
    const mix: Record<string,number> = {};
    for (const e of placed) for (const id of Array.isArray(e.goals) ? e.goals : []) {
      const kind = ledger?.goals[String(id)]?.kind ?? 'unknown'; mix[kind] = (mix[kind] ?? 0)+1;
    }
    const lostGoals = batches.filter(b => within(b.lostAt)).reduce((n,b) => n+b.goals.length,0);
    const runs = ledger && covered(fe) ? goalRuns(ev,lostGoals) : null;
    const harvested = covered(fe) ? ev.filter(e => e.kind === 'batch-harvested').reduce((n,e) => n+Number(e.envelopes ?? 0),0) : null;
    let spend = 0, idleHours = 0, idleKnown = !!ledger;
    for (const w of workers) {
      const end = Math.min(now, Date.parse(w.endedAt ?? (terminal.has(w.state) ? w.stateAt : new Date(now).toISOString())));
      spend += Math.max(0,end-Math.max(since,Date.parse(w.launchedAt)))/hour*w.hourlyUsd;
      const joined = se?.rows.find(e => e.kind === 'onboard' && e.host === w.host && Date.parse(String(e.ts)) >= Date.parse(w.launchedAt));
      const readyAt = Date.parse(joined ? String(joined.ts) : w.state === 'ready' ? w.stateAt : '');
      if (!Number.isFinite(readyAt) && end > since && terminal.has(w.state)) idleKnown = false;
      let cursor = Math.max(since,readyAt);
      const spans = batches.filter(b => b.host === w.host).map(b => [Date.parse(b.at),Date.parse(b.finishedAt ?? b.lostAt ?? (b.state === 'placed' ? new Date(now).toISOString() : ''))])
        .filter(([a,b]) => Number.isFinite(a) && Number.isFinite(b)).sort((a,b) => a[0]!-b[0]!);
      for (const [a,b] of spans) {
        if (a! > cursor) idleHours += Math.max(0,Math.min(a!,end)-cursor)/hour;
        cursor = Math.max(cursor,b!);
      }
      if (Number.isFinite(cursor)) idleHours += Math.max(0,end-cursor)/hour;
    }
    const cold = (se?.rows ?? []).filter(e => e.kind === 'onboard' && within(String(e.ts))).flatMap(e => {
      const w = workers.find(w => w.host === e.host);
      const ms = Date.parse(String(e.ts))-Date.parse(w?.launchedAt ?? ''); return ms >= 0 ? [ms/1000] : [];
    }).sort((a,b) => a-b);
    return { hours, placed: covered(fe) ? placed.reduce((n,e) => n+(Array.isArray(e.goals) ? e.goals.length : 0),0) : null,
      harvested, usablePrGoals: runs?.usable ?? null, endedGoals: runs?.ended ?? null,
      usablePrRatio: runs ? ratio(runs.usable,runs.ended) : null, canary, workKinds: covered(fe) ? mix : null,
      spots: fleet ? counts : null, readyRatio: currentSpot ? ratio(ready,live.length) : null,
      busyRatio: currentFleet && currentSpot ? ratio(busyJobs,live.length) : null,
      // Idle relative to fleet jobs: ready lifetime minus the union of batch execution intervals.
      idleSpotHours: currentSpot && currentFleet && idleKnown ? idleHours : null,
      evictions: fleet ? new Set((fleet.preemptions ?? []).filter(p => within(p.t ?? p.at ?? p.seenAt)).map(p => p.host + '/' + (p.t ?? p.at ?? p.seenAt))).size : null,
      lostJobs: ledger ? batches.filter(b => b.market === 'spot' && within(b.lostAt)).reduce((n,b) => n+b.goals.length,0) : null,
      coldStartP50Sec: covered(se) && cold.length ? cold[Math.floor((cold.length-1)/2)] : null,
      usdPerHour: currentSpot ? live.reduce((n,w) => n+w.hourlyUsd,0) : null,
      costPerHarvestedGoal: fleet && harvested ? spend/harvested : null };
  });
  const checks = [
    { key:'fleet-spot-starved', active: backlog === null || !currentSpot ? null : backlog > value(root,'backlog_n') && ready < value(root,'ready_m') },
    { key:'fleet-spot-idle', active: backlog === null || idleRatio === null ? null : backlog === 0 && idleRatio*100 > value(root,'idle_pct') },
  ].map(c => ({ ...c, owner: loadLiaisonMap()?.events.find(e => e.match.test(c.key + ':'))?.owner ?? null }));
  return { at: now, backlog, ready: currentSpot ? ready : null, idleRatio, rows, checks };
}
export type JointKpi = ReturnType<typeof jointKpi>;
export function formatJointKpi(k: JointKpi) {
  const n = (v: unknown): string => v == null ? '?' : typeof v === 'number' ? String(Math.round(v*1000)/1000) : typeof v === 'string' ? v : JSON.stringify(v);
  return ['Fleet + spot', 'window | placed | harvested goals | usable PR/ended goals | canary pass ratio | work kinds | provider/state | ready ratio | jobs/spot | fleet-idle spot-h | evictions/lost jobs | cold p50 sec | $/h | $/harvest',
    ...k.rows.map(r => [r.hours+'h',r.placed,r.harvested,r.endedGoals === null ? 'unmeasured' : `${n(r.usablePrGoals)}/${r.endedGoals} (${r.endedGoals ? n(r.usablePrRatio) : 'none ended'})`,r.canary,r.workKinds,r.spots,r.readyRatio,r.busyRatio,r.idleSpotHours,`${n(r.evictions)}/${n(r.lostJobs)}`,r.coldStartP50Sec,r.usdPerHour,r.costPerHarvestedGoal].map(n).join(' | ')),
    ...k.checks.map(c => `${c.key}: ${c.active === null ? 'UNKNOWN' : c.active ? 'ALARM' : 'clear'} owner=${c.owner ?? '?'} backlog=${k.backlog ?? '?'} ready=${k.ready ?? '?'} idle=${n(k.idleRatio)}`)].join('\n');
}
/** Guardian owns transitions; durable owner inbox keys make retries idempotent across a crash. */
export function publishJointAlarms(root: string, k: JointKpi) {
  const dir = join(root,'fleet-spot-kpi'); mkdirSync(dir,{recursive:true});
  const release = acquireLockSync(join(dir,'.lock'),{breakDeadHolder:true});
  try {
    const file = join(dir,'alarms.json'), states = read<Record<string,{active:boolean;generation:number}>>(file) ?? {};
    for (const c of k.checks) {
      if (c.active === null || !c.owner || c.active === (states[c.key]?.active ?? false)) continue;
      const generation = (states[c.key]?.generation ?? 0)+1;
      const transition = { ...c, generation, at:k.at };
      const posted = busPost(root,{from:c.owner,owner:c.owner,type:'status',key:`${c.key}:${generation}`,
        body:`${c.key}: ${c.active ? 'ALARM' : 'cleared'}; backlog=${k.backlog}, ready=${k.ready}, idle=${k.idleRatio}. ${c.active ? 'Reconcile fleet demand and spot supply.' : 'Mismatch resolved.'}`,
        refs:['fleet-spot-kpi/alarms.json']},{space:c.owner,now:k.at});
      if (posted.kind !== 'posted' && posted.kind !== 'duplicate') throw Error('Joint KPI owner notification failed');
      appendFileSync(join(dir,'events.jsonl'),JSON.stringify(transition)+'\n');
      states[c.key] = {active:c.active,generation}; writeJsonAtomic(file,states);
    }
  } finally { release(); }
}
