// Real federation CLI, guardian status and council gather + ledger projection. Mutation: remove nodeStatus's joint integration => RED.
// Process lifecycle: setsid/double-fork/sync-busy/reaper/windows/inherited-fd N/A (no subprocess lifecycle changes).
import { test, expect, spyOn } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { nodeStatus, loadSpotPolicy, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { jointKpi, formatJointKpi } from '../../../kit/fleet-spot-kpi/index.js';
import { readContextBus } from '../../../op-context-bus/bus.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { gather } from '../../../kit/flow-council/node.js';
import { setElanousConfigDir, getElanousConfigDirOverride, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { adviseLeaving } from '../../../worker/spot-park.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';

test('synthetic ledgers -> federation, guardian, council and owner transitions', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(),'joint-kpi-'));
  const config = getElanousConfigDirOverride(), seat = process.env.ELANOUS_SEAT_STATE;
  setElanousConfigDir(root); process.env.ELANOUS_SEAT_STATE = root;
  const res = join(root,'RES/graph-state');
  const path = (file:string) => join(file.startsWith('spot-workers/') ? res : root,file);
  try {
    const now = Date.now()+100, at = (minutes:number) => new Date(now-minutes*60000).toISOString();
    const put = (file:string, data:unknown) => { const p=path(file); mkdirSync(dirname(p),{recursive:true}); writeFileSync(p,JSON.stringify(data)); utimesSync(p,new Date(now),new Date(now)); };
    const events = (file:string, rows:unknown[]) => { put(file,{}); writeFileSync(path(file),rows.map(r=>JSON.stringify(r)).join('\n')+'\n'); };
    const offer = loadSpotPolicy(undefined,root).offers.find(o=>o.market==='spot')!;
    const worker = {...offer,host:'sim-worker',state:'ready',launchedAt:at(120),stateAt:at(110),hourlyUsd:2,idleSince:at(30)};
    const fleet = {workers:[worker],preemptions:[{host:worker.host,at:at(10),source:'sim'}],lastLaunchAt:at(120)};
    const ledger = {goals:{a:{status:'done',kind:'implement',at:at(10)},b:{status:'failed',kind:'repair',at:at(10)}},
      batches:{b:{host:worker.host,market:'spot',goals:['a','b'],at:at(50),lostAt:at(10),state:'lost'}}};
    put('spot-workers/fleet.json',fleet);
    put('spot-workers/facts.json',{at:at(0),load:{[worker.host]:0},desk:{},leases:[],monthSpendUsd:0});
    put('loop-agents/fleet-conductor/ledger.json',ledger);
    put('loop-agents/fleet-lead/last-tick.json',{at:now,canary_pass_ratio:1});
    events('loop-agents/fleet-conductor/events.jsonl',[
      {ts:at(80),kind:'placed',goals:['a']},{ts:at(50),kind:'placed',goals:['a','b']},
      {ts:at(10),kind:'batch-harvested',envelopes:2,goals:2,usablePrs:0},{ts:at(-1),kind:'placed',goals:['a']},
    ]);
    events('spot-workers/events.jsonl',[{ts:at(110),kind:'onboard',host:worker.host}]);
    const mails:string[]=[];
    const d = {root:res,stateRoot:root,seatState:root,now:new Date(now),policy:loadSpotPolicy(undefined,root),
      post:(_from:string,_to:string,body:string)=>{mails.push(body);return true;}} as unknown as SpotDeps;
    nodeStatus(d);
    const k = jointKpi(root,now,res), [short,long] = k.rows;
    expect(short).toMatchObject({hours:1,placed:2,harvested:2,usablePrGoals:0,endedGoals:4,usablePrRatio:0,
      canary:1,workKinds:{implement:1,repair:1},readyRatio:1,busyRatio:0,idleSpotHours:1/3,evictions:1,lostJobs:2,
      coldStartP50Sec:null,usdPerHour:2,costPerHarvestedGoal:1});
    expect(long).toMatchObject({hours:24,placed:3,harvested:2,coldStartP50Sec:600,costPerHarvestedGoal:2});
    expect(short!.spots).toEqual({[offer.provider+'/ready']:1});
    // Goal a is `done` in the ledger with no PR: it is not a success. Two harvested and two lost goals ended, none with a PR.
    expect(formatJointKpi(k)).toContain('usable PR/ended goals'); expect(formatJointKpi(k)).toContain('1h | 2 | 2 | 0/4 (0) |');
    const spoken = (rows:unknown[]) => { events('loop-agents/fleet-conductor/events.jsonl',rows); const seen = jointKpi(root,now,res); return [seen.rows[0]!.usablePrGoals,seen.rows[0]!.endedGoals,formatJointKpi(seen).split('\n')[2]!.split(' | ')[3]]; };
    const kept = readFileSync(path('loop-agents/fleet-conductor/events.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l) as unknown);
    expect(spoken([{ts:at(9),kind:'batch-harvested',goals:3,usablePrs:1},{ts:at(8),kind:'hq-shipped',pr:7},{ts:at(7),kind:'hq-shipped'}])).toEqual([2,5,'2/5 (0.4)']);
    expect(spoken([{ts:at(9),kind:'batch-harvested',goals:3}])).toEqual([null,null,'unmeasured']);
    events('loop-agents/fleet-conductor/events.jsonl',kept);
    expect(mails[0]).toContain(formatJointKpi(k));
    expect(JSON.parse(readFileSync(path('spot-workers/status.json'),'utf8')).fleetSpot).toEqual(k);
    // Advised spots with nothing to do: up to the limit the number is shown, past it the owner is told.
    const limit = opsNumber('fleet-spot-kpi.yaml#advised_idle_n',root), many = Array.from({length:limit+1},(_,i)=>({...worker,host:`advised-${i}`}));
    put('spot-workers/fleet.json',{...fleet,workers:many});
    const advised = () => { const seen = jointKpi(root,now,res); return [seen.advisedIdle!.length,seen.checks.find(c=>c.key==='fleet-spot-advised-idle')!.active,formatJointKpi(seen).includes(`idle after the cloud's advice: ${seen.advisedIdle!.length}`)]; };
    for (const w of many.slice(1)) adviseLeaving(root,w.host,at(1),now,now+60000);
    expect(advised()).toEqual([limit,false,true]);
    adviseLeaving(root,many[0]!.host,at(1),now,now+60000);
    expect(advised()).toEqual([limit+1,true,true]);
    expect(jointKpi(root,now,res).checks.find(c=>c.key==='fleet-spot-advised-idle')!.owner).toBeTruthy();
    put('spot-workers/fleet.json',fleet);
    const live = {map:{nodes:[],edges:[]},version:null,unmeasured:[]} as unknown as Parameters<typeof gather>[2];
    expect(JSON.parse(gather(root,now,live).agenda).fleetSpot).toEqual(k);
    const output = spyOn(console,'log').mockImplementation(()=>{});
    try {
      await runFedKpiCli({json:true},{now:()=>new Date(now),observeIdle:async()=>null,readHands:async()=>null});
      expect(JSON.parse(String(output.mock.calls.at(-1)?.[0])).fleetSpot).toEqual(k);
      await runFedKpiCli({}, {now:()=>new Date(now),observeIdle:async()=>null,readHands:async()=>null});
      expect(String(output.mock.calls.at(-1)?.[0])).toContain(formatJointKpi(k));
    } finally { output.mockRestore(); }
    const notices = (owner:string) => readContextBus(root,{space:owner}).filter(r=>r.body.startsWith('fleet-spot-'));
    expect(notices('GUARDIAN')).toHaveLength(1);
    nodeStatus(d); expect(notices('GUARDIAN')).toHaveLength(1);
    const n = opsNumber('fleet-spot-kpi.yaml#backlog_n',root)+1;
    const queued = {...ledger,goals:Object.fromEntries(Array.from({length:n},(_,i)=>['q'+i,{status:'verified',kind:'implement',at:at(0)}]))};
    put('loop-agents/fleet-conductor/ledger.json',queued);
    put('spot-workers/fleet.json',{...fleet,workers:[{...worker,state:'joining'}]});
    nodeStatus(d); nodeStatus(d);
    expect(notices('GUARDIAN')).toHaveLength(2); expect(notices('TC')).toHaveLength(1);
    expect(notices('TC')[0]?.owner).toBe('TC'); expect(notices('TC')[0]?.body).toContain('ALARM');
    put('spot-workers/fleet.json',fleet); nodeStatus(d); nodeStatus(d);
    expect(notices('TC')).toHaveLength(2); expect(notices('TC')[1]?.body).toContain('cleared');
    put('spot-workers/facts.json',{at:at(120),load:{},leases:[],monthSpendUsd:0}); nodeStatus(d);
    expect(jointKpi(root,now,res).checks.every(c=>c.active===null)).toBe(true);
    expect(notices('TC')).toHaveLength(2);
    // Unknown observations retain the last alarm state; restored evidence can start a new episode.
    put('spot-workers/facts.json',{at:at(0),load:{},leases:[],monthSpendUsd:0});
    put('loop-agents/fleet-conductor/ledger.json',{...ledger,batches:{...ledger.batches,
      active:{host:worker.host,market:'spot',goals:['x'],at:at(5),state:'placed'}}});
    nodeStatus(d); expect(jointKpi(root,now,res).rows[0]?.busyRatio).toBe(1);
    expect(notices('GUARDIAN')).toHaveLength(2);
    put('loop-agents/fleet-conductor/ledger.json',ledger); nodeStatus(d); nodeStatus(d);
    expect(notices('GUARDIAN')).toHaveLength(3);
    rmSync(path('spot-workers/facts.json')); nodeStatus(d);
    expect(jointKpi(root,now,res).checks.every(c=>c.active===null)).toBe(true);
    expect(notices('GUARDIAN')).toHaveLength(3);
  } finally {
    if (config) setElanousConfigDir(config); else resetElanousConfigDir();
    if (seat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE=seat;
    rmSync(root,{recursive:true,force:true});
  }
});
