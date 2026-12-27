import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { submitFailure, failures } from '../../../kit/failure-inbox/index.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { triageCountOnce, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy } from '../../../kit/pr-aging/index.js';
import { nodeExecution, nodePlace, readLedger, loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

const now = Date.now(), hour = 3600000, at = new Date(now).toISOString(), head = 'a'.repeat(40);
let root: string;
afterEach(() => rmSync(root, { recursive:true, force:true }));
function world(freeHosts = 1) {
  root = mkdtempSync(join(tmpdir(),'axes-'));
  const dir = join(root,'loop-agents/fleet-conductor');
  const db = openTriggerRegistry(root);
  try {
    for (const graph of ['pr-triage','fleet-conductor'])
      registerTrigger(db,readTriggerDecl('graphs/triggers/' + graph + '.yaml',process.cwd()),{now:new Date(now)});
  } finally { db.close(); }
  const calls: string[][] = [];
  const tick = (time = now, count = 1, prs?: {number:number;headRefOid:string;updatedAt:string}[]) => catchTick(root,time,{
    git: () => ({status:1,stdout:'',stderr:''}), hosts: () => ['a','b'], decisions:[],
    snapshot:{at:time,count,prs}, door: args => { calls.push([...args]); return {rc:0,out:''}; },
  }).result;
  writeJsonAtomic(join(dir,'candidates.json'),{at,capacity:{room:freeHosts,freeHosts,queued:0}});
  const seed = (goals:object) => writeJsonAtomic(join(dir,'ledger.json'),{goals,batches:{},pregates:{}});
  seed({});
  const fires = () => {
    const db = openTriggerRegistry(root);
    try { return db.query('SELECT graph_id FROM graph_trigger_fires').all(); } finally { db.close(); }
  };
  return {dir,tick,calls,seed,fires};
}

test('slow decrease wakes the real triage pass and enqueues a fleet review without parked heads', async () => {
  const {tick,dir,fires} = world();
  tick(now-hour, 10);
  expect(tick().numbers.open_prs_decrease_per_h).toBe(9);
  expect(fires()).toContainEqual({graph_id:'pr-triage'});
  const deps = { stateRoot:root, now:()=>new Date(now), headTimes:()=>new Map([[head,now]]),
    listPrs:async()=>[{number:1,author:'',head,base:'main',state:'OPEN' as const,draft:false,headRef:'feature',title:'Change',files:['src/change.ts']}] };
  const src = {board:[],seatRoot:root,cellOf:()=>null,reviewMust:()=>null,reviewFail:()=>false};
  const policy = livePrTriagePolicy()!;
  expect((await triageCountOnce(deps,policy,src)).outcome).toBe('due');
  await triageRunOnce(deps,policy,new Date(now),{force:false,enabled:true,started:Date.now()},
    ()=>({ready:()=>({ok:false}),alive:()=>false,close:()=>({ok:false}),incidents:()=>({opened:[],open:0})}),
    {board:[],queue:join(root,'queue'),facts:new Map(),decide:()=> 'keep'},src);
  expect(Object.values(readLedger({dir}).goals)[0]?.triage?.[0]).toMatchObject({pr:1,head});
  const ports = {hosts:()=>['idle'],missionAvailable:()=>({door:'native',why:'fixture'}),
    launchMission:()=>({ok:true,id:'review'})} as unknown as ConductorPorts;
  const d = {dir,ports,now:new Date(now),runId:'review',policy:loadFleetConductorPolicy()};
  nodeExecution(d);
  nodePlace(d);
  expect(Object.values(readLedger(d).batches)[0]?.missionId).toBe('review');
});

test('no placements and no free bodies route one inbox row to HEAL',async()=>{
  const {tick,calls} = world(0);
  tick(now-hour/2);
  expect(calls.some(a=>a[6]==='fleet-capacity')).toBe(false);
  tick(); tick();
  for (const a of calls.filter(a=>a[6]==='fleet-capacity'))
    await submitFailure(a[2]!,{kind:a[4] as 'host',ref:a[6],by:a[8],evidence:a[10]},root,now);
  expect(failures(root)).toMatchObject([{owner:'HEAL',status:'routed',count:1}]);
});

test('strict majority pauses the wave, equality resumes with the stale cell first',()=>{
  const {tick,dir,seed,fires} = world();
  const triedHosts: string[] = [];
  const goal = (id:string,status:string,priority='P0') => ({id,status,priority,kind:'implement',world:'ops',
    version:'test',route:'goal',at,attempts:triedHosts.length,triedHosts,title:id,done:'',why:'',files:['src/change.ts']});
  const goals = {a:goal('a','failed'),b:goal('b','failed'),c:goal('c','done'),fresh:goal('fresh','verified'),
    stale:{...goal('stale','verified','P1'),at:new Date(now-2*hour).toISOString()}};
  seed(goals);
  const ports = {hosts:()=>['idle'],accountPin:()=>({account:null,why:''}),launch:()=>({ok:true,detail:''})} as unknown as ConductorPorts;
  const d = {dir,ports,now:new Date(now),runId:'test',policy:loadFleetConductorPolicy()};
  expect(tick().numbers.outcome_fail_ratio_1h).toBeCloseTo(2/3);
  expect(nodePlace(d).why).toBe('outcome_fail_ratio_1h');
  seed({...goals,d:goal('d','done')});
  expect(tick().numbers.stale_owned_cells).toBe(1);
  expect(fires()).toContainEqual({graph_id:'fleet-conductor'});
  nodePlace(d);
  expect(readLedger(d).goals.stale).toMatchObject({status:'placed',host:'idle'});
  expect(Object.values(readLedger(d).batches)[0]?.goals[0]).toBe('stale');
});

test('idle boundary, changed heads and partial canary are reported independently',()=>{
  const {tick,calls} = world();
  writeJsonAtomic(join(root,'loop-agents/fleet-lead/last-tick.json'),{at:now,canary_pass_ratio:2/3});
  writeJsonAtomic(join(root,'land-graph/pr-triage.jsonl'),{at,pr:1,head,state:'readied'});
  const prs = [1,2].map(number=>({number,headRefOid:head,updatedAt:new Date(now-2*hour+number-1).toISOString()}));
  const result = tick(now,2,prs);
  expect(result.numbers).toMatchObject({idle_2h_prs:1,new_untriaged_prs:1,canary_pass_ratio:2/3});
  expect(result.active).toContain('Fleet canary below target:fleet-canary');
  expect(calls.some(a=>a[0]==='fail' && a[1]==='submit' && a[6]==='fleet-canary')).toBe(true);
  expect(readJson(join(root,'loop-agents/fed-auditor/catch/heal.json'))).toMatchObject({
    episodes: {'Fleet canary below target:fleet-canary': {line:'Fleet canary below target', ref:'fleet-canary', owner:'RUN-DOCTOR', status:'open'}},
  });
});
