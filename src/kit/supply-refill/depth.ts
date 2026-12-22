import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire } from '../../loops/trigger-registry.js';
import { clampOpsNumber, policiesDir, repoRoot, withOpsValues } from '../ops-values/reader.js';
import { fresh, supplyPickablePolicy } from '../supply-pickable/live.js';

export const home = (root:string) => join(root,'supply-refill');
export const json = (path:string) => existsSync(path) ? JSON.parse(readFileSync(path,'utf8')) : null;
type PlaceTickEvent = {
  run?: string; kind?: string; idle?: boolean; reason?: string; queued?: number;
  holds?: Array<{ code?: string }>;
};
function lastPlaceTick(dir: string, run: string): PlaceTickEvent | null {
  const file = join(dir, 'events.jsonl');
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (!line) continue;
    try {
      const row = JSON.parse(line) as PlaceTickEvent;
      if (row.run === run && row.kind === 'place-tick') return row;
    } catch { /* ignore malformed lines */ }
  }
  return null;
}
export function policy(root:string) {
  const file = 'roster-depth.yaml';
  const p = withOpsValues(file,parse(readFileSync(join(policiesDir(),file),'utf8')),{stateRoot:root}) as Record<string,unknown>;
  const num = (key:string) => clampOpsNumber(file+'#'+key, p[key] as number);
  return { floor:num('placeable_roster_depth'), total:num('roster_total'), main:num('main'), reserve:num('reserve'),
    must:num('must'), ratio:num('basics_per_feature'), minutes:num('time_below_floor_min'), low:num('watch_low_min'),
    idle:num('watch_idle_min'), max:num('author_max'), backlog:String(p.backlog), plans:String(p.plan_docs) };
}
export function latest(root:string, now:number) {
  const tick = json(join(home(root),'tick.json'));
  return tick && fresh(tick.at,now,supplyPickablePolicy().freshMin) ? tick : null;
}
export async function observeFleet(root:string, dir:string, run:string, now:Date, placed:number|null) {
  const c = json(join(dir,'candidates.json'));
  if (c?.run !== run || !c.supply?.read || !c.supply.depth) return;
  const p = policy(root), d = c.supply.depth, t = now.getTime(), prior = latest(root,t);
  const prev = prior?.version === c.boards[0] ? prior : null;
  const low = d.placeable < p.floor ? prev?.low ?? t : null;
  const placeTick = lastPlaceTick(dir, run);
  // Idle placement only belongs to SUPPLY when hosts are genuinely spare (not draining or held by stage-cap/wave-pause)
  // and SUPPLY has not already met the depth floor with verified goals queued in the conductor.
  const heldByPolicy = !!c.claimFreeze || (placeTick !== null && (
    placeTick.idle === false ||
    placeTick.reason === 'outcome_fail_ratio_1h' ||
    placeTick.reason?.startsWith('claim freeze') === true ||
    placeTick.reason?.startsWith('Fleet implementation stage has no free slots') === true ||
    (placeTick.holds ?? []).some(h => h.code === 'stage-cap' || h.code === 'host-draining')
  ));
  const supplySupplied = d.placeable >= p.floor && (
    (c.supply.why?.['taken:verified'] ?? 0) > 0 ||
    (placeTick?.queued ?? 0) > 0
  );
  const idle = placed === 0 && c.capacity.freeHosts > 0 && !heldByPolicy && !supplySupplied ? prev?.idle ?? t : null;
  const minutes = (start:number|null) => start === null ? 0 : (t-start)/60000;
  const kpi = `SUPPLY placeable_roster_depth=${d.placeable}/${p.floor} roster_total=${d.main+d.reserve}/${p.total} MUST=${d.must}/${p.must} main=${d.main}/${p.main} reserve=${d.reserve}/${p.reserve} basics:features=${d.basics}:${d.features} target=${p.ratio}:1 time_below_floor_min=${Math.floor(minutes(low))}/${p.minutes}`;
  const tick = {at:now.toISOString(), run, version:c.boards[0], ...d, placed, low, idle, kpi};
  const path = join(home(root),'tick.json');
  mkdirSync(home(root),{recursive:true});
  writeFileSync(path+'.'+process.pid,JSON.stringify(tick));
  renameSync(path+'.'+process.pid,path);
  const pending = json(join(home(root),'pending.json'));
  if (pending && pending.version === tick.version && Date.parse(c.at) > pending.addedAt && !pending.checked) {
    const check = {...pending, checked:run, placeable:d.placeable, ok:d.placeable > 0};
    if (check.ok) writeFileSync(join(home(root),'verified.json'),JSON.stringify(check));
    appendFileSync(join(home(root),'checks.jsonl'),JSON.stringify(check)+'\n');
    writeFileSync(join(home(root),'pending.json'),JSON.stringify(check));
  }
  try {
    const db = openTriggerRegistry(root);
    try {
      const decl = readTriggerDecl('graphs/triggers/supply-refill.yaml',repoRoot());
      if (!listTriggers(db).some(row => row.graphId === decl.graphId)) registerTrigger(db,decl,{now});
      if (d.placeable < p.floor) requestFire(db,decl.graphId,now,d.placeable ? 'Placeable roster below floor' : 'No placeable cells');
    } finally { db.close(); }
  } catch (error) { appendFileSync(join(home(root),'errors.jsonl'),JSON.stringify({run,error:String(error)})+'\n'); }
  if (minutes(low) > p.low || minutes(idle) > p.idle) {
    const { submitFailure } = await import('../failure-inbox/index.js');
    await submitFailure('SUPPLY roster depth or idle placement breach',{kind:'loop',ref:'supply-refill',by:'WATCH',
      evidence:JSON.stringify({tick, skipped:c.skipped, blocked:c.rosterBlocked, why:c.supply.why, capacity:c.capacity.why})},root,t);
  }
}
