import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activeLease, loadFleet, loadSpotPolicy, paceUsd, budgetUsd, type SpotFacts } from '../../res-graphs/spot-workers.js';
import { loadVmAutoscalePolicy, type AutoscaleFacts } from '../../res-graphs/vm-autoscale.js';
import { loadVmRosterPolicy } from '../../res-graphs/vm-roster.js';
import { resRoot } from '../../res-graphs/burst.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { openTriggerRegistry, requestFire } from '../../loops/trigger-registry.js';
import { raise, type RaiseInput } from '../incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../incident/live.js';
import { liveDeps, nodeExecution, nodePlace, readLedger, ledgerReadState, takeWhole, type ConductorDeps } from '../fleet-conductor/graph-nodes.js';
import { MINUTE } from '../pipeline-council/index.js';
import { loadCouncil, tailRows } from '../pipeline-council/node.js';
import { opsNumber } from '../ops-values/reader.js';
import type { StageRow } from '../stage-capacity/index.js';
import type { CostOrder } from './cost-order.js';

const hour = 60 * MINUTE, day = 24 * hour;
let tailBytes: number | undefined;
const tail = <T>(file: string) => existsSync(file) ? tailRows(file, tailBytes ??= loadCouncil().policy.meeting.tail_bytes) as T[] : [];
const read = <T>(file: string): T | undefined => existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : undefined;
type Row = { host: string; at: number; tier: string; rate: number; usd: number; minutes: number; idle: number;
  slotMinutes: number; harvests: number; greens: number; lands: number; churn: number };
type State = CostOrder & { since: Record<string, number>; waitSince?: { impl?: number; pregate?: number }; rows: Row[]; line: string };
export type CostPorts = { res: string; fleet: ConductorDeps; watch: (input: RaiseInput) => boolean };

export function costTick(root: string, now: number, period: number, stages: readonly StageRow[], binding?: StageRow, io?: CostPorts, acting = true) {
  if (!io && root !== elanousStateRoot()) return;
  const date = new Date(now), res = io?.res ?? resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
  const spot = read<SpotFacts>(join(res,'spot-workers/facts.json'));
  const vm = read<AutoscaleFacts>(join(res,'vm-autoscale/facts.json'));
  if (!spot && !vm) return;
  const file = join(root,'flow-council/cost.json'), prev = read<State>(file);
  const fleet = loadFleet(res), workers = new Map(fleet.workers.map(w => [w.host,w]));
  const sp = loadSpotPolicy(undefined,root), vp = loadVmAutoscalePolicy(undefined,root);
  const d = io?.fleet ?? liveDeps({runId:'cost-'+now,input:{vars:{stateRoot:root}}});
  if (ledgerReadState(d) === 'corrupt') throw Error('Cannot measure paid capacity with a corrupt fleet ledger');
  const ledger = readLedger(d), batches = Object.values(ledger.batches);
  const start = Math.floor(now/hour)*hour, midnight = Math.floor((now+9*hour)/day)*day-9*hour;
  const first = Math.min(midnight,start-2*hour), rows = new Map<string,Row>();
  const row = (host: string, time: number) => {
    const at = Math.floor(time/hour)*hour, key = host+'/'+at;
    if (!rows.has(key)) rows.set(key,{host,at,tier:workers.get(host)?.market ?? 'unmetered',rate:0,usd:0,
      minutes:0,idle:0,slotMinutes:0,harvests:0,greens:0,lands:0,churn:0});
    return rows.get(key)!;
  };
  function span(host: string, from: number, to: number, add: (r: Row, minutes: number) => void) {
    for (let t = Math.max(first,from); t < Math.min(now,to);) {
      const r = row(host,t), end = Math.min(now,to,r.at+hour);
      add(r,(end-t)/MINUTE);
      t = end;
    }
  }
  const bill = (rate: number) => (r: Row,m: number) => {
    if (r.tier === 'unmetered') r.tier = 'on-demand';
    r.rate = rate; r.usd += rate*m/60; r.minutes += m;
  };
  const sample = loadVmRosterPolicy().sampleMin*MINUTE;
  for (const s of tail<{ts:string;host:string;hourlyUsd:number}>(join(res,'vm-roster/samples.jsonl'))) {
    const t = Date.parse(s.ts);
    if (!workers.has(s.host) && s.hourlyUsd > 0 && t <= now) span(s.host,t-sample,t,bill(s.hourlyUsd));
  }
  // VM samples and fleet lifetimes overlap. A fleet host is metered only by its lifetime.
  const blocked = new Set<string>();
  for (const w of workers.values()) {
    const from = Date.parse(w.launchedAt), end = w.endedAt ? Date.parse(w.endedAt) :
      ['gone','failed','retired'].includes(w.state) ? Date.parse(w.stateAt) : now;
    span(w.host,from,end,bill(w.hourlyUsd));
    if (w.market === 'spot' && w.state === 'gone' && end >= from && end-from < hour && end <= now && end >= now-day) {
      blocked.add(w.type);
      if (end >= first) row(w.host,end).churn++;
    }
  }
  const owners = new Map<number,string>(), busy = new Set<string>();
  for (const b of batches) {
    if (b.state === 'placed') busy.add(b.host);
    const end = Date.parse(b.finishedAt ?? b.lostAt ?? (b.state === 'placed' ? date.toISOString() : ''));
    span(b.host,Date.parse(b.at),end,(r,m) => r.slotMinutes += m*b.goals.length);
    for (const output of Object.values(b.produced ?? {})) {
      const pr = Number(/^pr:(\d+)$/.exec(output)?.[1]);
      if (!pr || owners.has(pr)) continue;
      owners.set(pr,b.host);
      if (end >= first && end <= now) row(b.host,end).harvests++;
    }
  }
  for (const g of Object.values(ledger.pregates)) if (g.state === 'running' && g.host) busy.add(g.host);
  for (const e of tail<{ts:string;kind:string;host:string;verdict:string}>(join(d.dir,'events.jsonl'))) {
    const t = Date.parse(e.ts);
    if (e.kind === 'pregate-done' && e.verdict === 'pass' && t >= first && t <= now) row(e.host,t).greens++;
  }
  const landed = new Set<number>();
  for (const e of tail<{at:string;event:string;result:string;pr:number;synthetic?:boolean}>(join(root,'land-graph/ledger.jsonl'))) {
    const t = Date.parse(e.at);
    if (e.synthetic || !(t >= first && t <= now) || landed.has(e.pr) || e.event !== 'landed' && e.result !== 'auto-merged') continue;
    landed.add(e.pr);
    row(owners.get(e.pr) ?? 'unattributed',t).lands++;
  }
  for (const r of prev?.rows ?? []) if (r.at >= first && r.idle) row(r.host,r.at).idle = r.idle;
  const since: Record<string,number> = {}, freshPrev = Boolean(prev && prev.until >= now && prev.at <= now);
  const fresh = (at: string | null, age: number) => at && now >= Date.parse(at) && now-Date.parse(at) <= age*MINUTE;
  function observe(host: string, rate: number, load: number | null | undefined, threshold: number) {
    if (!(rate > 0)) return;
    const current = row(host,now);
    current.rate = rate;
    if (!workers.has(host)) current.tier = 'on-demand';
    if (load == null || load < 0 || !(load < threshold) || busy.has(host) || spot?.desk?.[host] || spot?.placed?.[host]
      || activeLease(vm?.leases ?? [],host,date) || activeLease(spot?.leases ?? [],host,date)) return;
    since[host] = freshPrev ? prev!.since[host] ?? now : now;
    if (prev && since[host] < now) span(host,prev.at,now,(r,m) => {
      r.idle += m;
      if (!r.rate) { r.rate = rate; r.tier = current.tier; }
    });
  }
  if (spot && fresh(spot.at,sp.launchWhen.maxFactAgeMin)) for (const w of workers.values())
    if (w.state === 'ready') observe(w.host,w.hourlyUsd,spot.load[w.host],sp.fleet.idleLoadPerCpuMax);
  if (vm && fresh(vm.at,vp.maxFactAgeMin) && fresh(vm.snapshotAt,vp.maxFactAgeMin)) for (const v of vm.vms) {
    const h = vm.hosts.find(h => h.host === v.host);
    if (v.status === 'running' && !workers.has(v.host) && h && h.ncpu && h.load1 != null && fresh(h.loadAt,vp.maxFactAgeMin))
      observe(v.host,v.hourlyUsd,h.load1/h.ncpu,vp.idle.loadPerCpuMax);
  }
  // Keep completed hours when a bounded event tail rolls past today's first observations.
  for (const old of prev?.rows ?? []) if (old.at >= first && old.at < start) {
    const r = row(old.host,old.at);
    for (const key of ['greens','lands','harvests','slotMinutes'] as const) r[key] = Math.max(r[key],old[key]);
  }
  const all = [...rows.values()];
  const totals = (from: number,to: number) => {
    const selected = all.filter(r => r.at >= from && r.at < to);
    const sum = (f:(r:Row)=>number) => selected.reduce((a,r)=>a+f(r),0);
    const usd = sum(r=>r.usd), lands = sum(r=>r.lands), minutes = sum(r=>r.tier==='spot'?r.minutes:0);
    return { usd, lands, per: lands ? usd/lands : null, idle:sum(r=>r.idle*r.rate/60),
      yield:minutes ? sum(r=>r.tier==='spot'?r.harvests:0)*60/minutes : null };
  };
  const daily = totals(midnight,now+hour), last = totals(start-hour,start), prior = totals(start-2*hour,start-hour);
  const rising = last.lands === prior.lands && last.per != null && prior.per != null && last.per > prior.per;
  const line = 'Today (KST) $'+daily.usd.toFixed(2)+' spent · $/landing '+(daily.per?.toFixed(2) ?? 'n/a')+
    ' · idle-paid $'+daily.idle.toFixed(2)+' · spot harvests/h '+(daily.yield?.toFixed(2) ?? 'n/a');
  const idle = Object.keys(since).sort((a,b)=>row(b,now).rate-row(a,now).rate);
  const capable = (purpose:string) => {
    const eligible = new Set(idle.length ? d.ports.hosts(purpose) : []);
    return idle.filter(h=>eligible.has(h));
  };
  const impl = capable(d.policy.placement.purpose), pregate = capable(d.policy.pregate.purpose);
  const waiting = (stage:string) => (stages.find(r=>r.id===stage)?.queue ?? 0)>0;
  const verified = Object.values(ledger.goals).some(g=>g.status==='verified');
  const backlog = verified || waiting('impl') || waiting('hands');
  const drain: string[] = [], limit = opsNumber('flow-council.yaml#idle_paid_min',root)*MINUTE;
  // IDLE-ONLY-IF-USABLE (12-22 12:59: one idle fixed host that could take no fleet work stopped every paid launch for an hour). A host
  // covers waiting work only if it can take it: its role admits the work, a measured body door is open, and it has not already sat idle
  // through a whole council period while the work waited — whatever keeps work off it, it is not supply.
  const waitSince: { impl?: number; pregate?: number } = {};
  if (backlog) waitSince.impl = freshPrev ? prev!.waitSince?.impl ?? now : now;
  if (waiting('pregate')) waitSince.pregate = freshPrev ? prev!.waitSince?.pregate ?? now : now;
  const refusing = (host:string, sinceWait:number|undefined) => sinceWait != null && now-Math.max(since[host],sinceWait) >= period;
  const door = (host:string) => {
    const open = d.ports.bodyDoor;
    if (!open) return true;
    try { return open(host); } catch { return false; }
  };
  const usable = { impl: impl.filter(h=>door(h) && !refusing(h,waitSince.impl)), pregate: pregate.filter(h=>!refusing(h,waitSince.pregate)) };
  for (const host of idle) {
    if (vm?.hosts?.some(h=>h.host===host && h.hq) || vm?.vms?.some(v=>v.host===host && v.protect)) continue;
    if (!stages.length || impl.includes(host) && stages.some(r=>['impl','hands'].includes(r.id) && r.queue == null)
      || pregate.includes(host) && stages.some(r=>r.id==='pregate' && r.queue == null)
      || impl.includes(host) && backlog || pregate.includes(host) && waiting('pregate')) continue;
    if (now-since[host] <= limit && !(rising && since[host]<now)) continue;
    const input = {key:'idle-paid:'+host,by:'WATCH',owner:'GUARDIAN',detail:'Drain idle paid worker '+host+
      ' after '+Math.floor((now-since[host])/MINUTE)+' min without compatible work. '+line};
    const watch = !acting ? false : io ? io.watch(input) : (() => {
      const port = liveIncidentIo(root,msgStoreMail('WATCH'));
      return port && raise(port,input,date).outcome !== 'refused';
    })();
    if (watch) drain.push(host);
  }
  const pace = spot && fresh(spot.at,sp.launchWhen.maxFactAgeMin) ? paceUsd(spot,fleet) : null;
  const budgetHold = pace == null || !Number.isFinite(pace) || pace >= budgetUsd(sp);
  const state: State = {at:now,until:now+2*period,impl,pregate,usable,drain,blocked:[...blocked],since,waitSince,rows:all,line};
  if (acting) { writeFileSync(file+'.tmp',JSON.stringify(state)); renameSync(file+'.tmp',file); }
  let action = 'observe';
  if (acting && (impl.length && backlog || pregate.length && waiting('pregate'))) {
    const lock = impl.length && verified && binding?.id !== 'pregate' ? takeWhole(d) : null;
    if (lock?.ok) {
      try { nodeExecution(d); action = nodePlace(d).outcome; } finally { lock.done(); }
    }
    if (action !== 'placed') {
      const db = openTriggerRegistry(root);
      try { action = requestFire(db,'fleet-conductor',date,'Idle paid capacity') ? 'queued' : 'pending'; }
      finally { db.close(); }
    }
  }
  return { line, action, drain, rising, budgetHold, blocked:state.blocked, idle, impl, pregate };
}
