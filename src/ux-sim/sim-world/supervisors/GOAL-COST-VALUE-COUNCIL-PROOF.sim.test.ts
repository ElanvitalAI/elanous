import { guardAutoscale, emptyClock, loadVmAutoscalePolicy } from '../../../res-graphs/vm-autoscale.js';
import { costOrder } from '../../../kit/flow-council/cost-order.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { MINUTE as minute } from '../../../kit/pipeline-council/index.js';
// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) N/A.
import { expect, test, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tune } from '../../../kit/flow-council/levers.js';
import { loadFleetConductorPolicy, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotPolicy, nodeLaunch, type SpotDeps } from '../../../res-graphs/spot-workers.js';

let root: string;
afterEach(()=>rmSync(root,{recursive:true,force:true}));
function scene() {
  root = mkdtempSync(join(tmpdir(),'cost-'));
  const dir = join(root,'loop-agents/fleet-conductor'), host = 'paid-fixture', local = 'local-fixture';
  for (const name of ['loop-agents/fleet-conductor','flow-council','stage-capacity','spot-workers','land-graph'])
    mkdirSync(join(root,name),{recursive:true});
  const put = (name:string,data:unknown) => writeFileSync(join(root,name),JSON.stringify(data));
  const base = Date.parse('2026-12-01T03:00:00Z'), at = (m:number)=>new Date(base+m*minute).toISOString();
  const policy = loadFleetConductorPolicy(), incidents: unknown[] = [];
  const ports = { hosts:()=>[local,host], accountPin:()=>({account:null,why:'sim'}),
    preemptible:(h:string)=>h===host, missionAvailable:()=>({door:'native',why:'sim'}),
    launchMission:()=>({ok:true,id:'mission'}), readMission:()=>({status:'running',id:'mission'}), launch:()=>({ok:true,detail:'started'}) } as unknown as ConductorPorts;
  const offer = loadSpotPolicy(undefined,root).offers.find(o=>o.market==='spot')!;
  const worker = {...offer,host,market:'spot',state:'ready',launchedAt:at(-90),hourlyUsd:2};
  put('spot-workers/fleet.json',{workers:[worker]});
  put('loop-agents/fleet-conductor/ledger.json',{goals:{},batches:{}});
  async function tick(m:number, queue=0, leases:unknown[]=[]) {
    const now = new Date(at(m));
    put('stage-capacity/latest.json',{at:at(m),aux:{},verdict:{},stages:[{id:'impl',queue},{id:'pregate',queue:0}]});
    put('spot-workers/facts.json',{at:at(m),load:{[host]:0},leases,desk:{},placed:{}});
    return (await tune(root,+now,30*minute,undefined,{res:root,fleet:{dir,now,policy,ports,runId:'sim-'+m},
      watch:input=>{incidents.push(input);return true;}})).cost;
  }
  return {tick,put,at,worker,dir,host,incidents,offer};
}
test('one council tick places the roster goal on paid capacity ahead of local',async()=>{
  const {tick,put,at,host,dir} = scene();
  put('loop-agents/fleet-conductor/ledger.json',{goals:{EDIT:{id:'EDIT',title:'Edit',version:'sim',kind:'implement',
    world:'ops',priority:'P0',route:'goal',done:'',why:'',status:'verified',attempts:0,at:at(0),triedHosts:[],rosterRank:1,goal:'Edit'}},batches:{}}); // Source: R-TST36, initial nodeRoute attempt count and first roster position.
  expect((await tick(0,1))?.action).toBe('placed');
  expect(readLedger({dir}).goals.EDIT).toMatchObject({host,status:'placed'});
},30000);
test('short spot lifetime blocks the actual replacement launch for its type',async()=>{
  const {tick,put,at,worker,offer} = scene();
  put('spot-workers/fleet.json',{workers:[{...worker,state:'gone',endedAt:at(-45)}]});
  expect((await tick(0))?.blocked).toEqual([offer.type]);
  const d = {root,stateRoot:root,now:new Date(at(0)),policy:loadSpotPolicy(undefined,root)} as SpotDeps;
  expect(await nodeLaunch(d,offer)).toMatchObject({outcome:'none',why:expect.stringContaining(`holds ${offer.type}`)});
},30000);
test('flat landings, rising spend and no work bring forward WATCH drain. Lease resets idle',async()=>{
  const {tick,at,host,incidents,put} = scene();
  writeFileSync(join(root,'land-graph/ledger.jsonl'),[-75,-15].map((m,pr)=>JSON.stringify({event:'landed',pr:pr+1,at:at(m)})).join('\n'));
  put('loop-agents/fleet-conductor/ledger.json',{goals:{},batches:{done:{host,at:at(-88),finishedAt:at(-80),
    goals:['EDIT'],state:'harvested',produced:{EDIT:'pr:1'}}}});
  put('loop-agents/fleet-conductor/events.jsonl',{ts:at(-76),kind:'pregate-done',host,verdict:'pass'});
  expect((await tick(-10))?.drain).toEqual([]);
  expect(await tick(0)).toMatchObject({rising:true,drain:[host],line:expect.stringContaining('$/landing 1.50')});
  expect(incidents).toMatchObject([{by:'WATCH',owner:'GUARDIAN'}]);
  const state = JSON.parse(readFileSync(join(root,'flow-council/cost.json'),'utf8'));
  expect(state.rows).toContainEqual(expect.objectContaining({host,slotMinutes:8,harvests:1,greens:1,lands:1}));
  expect((await tick(30,0,[{host,state:'active'}]))?.idle).toEqual([]);
},30000);

test('idle timeout hands an on-demand worker to Guardian, preserving the stop guard',async()=>{
  const {tick,at,put,host} = scene();
  const policy = loadVmAutoscalePolicy(undefined,root);
  put('spot-workers/fleet.json',{workers:[]});
  mkdirSync(join(root,'vm-autoscale'));
  const facts = (m:number) => ({at:at(m),snapshotAt:at(m),stageSlotsAt:null,stages:[],leases:[],startRates:{},monthSpendUsd:0,
    hosts:[{host,ncpu:1,load1:0,loadAt:at(m),hq:false,healthy:true,gate:true,startable:true}],
    vms:[{host,status:'running',hourlyUsd:1,protect:false,inMap:true,name:host,provider:'fixture'}],
    owners:{[host]:{source:policy.systemStartSources[0]!,at:at(0)}}});
  const limit = opsNumber('flow-council.yaml#idle_paid_min',root);
  for (const m of [0,limit,limit+1]) {
    put('vm-autoscale/facts.json',facts(m));
    expect((await tick(m))?.drain).toEqual(m>limit?[host]:[]);
  }
  const now = new Date(at(limit+1));
  const vm = facts(limit+1) as unknown as Parameters<typeof guardAutoscale>[0];
  const candidate = (ok:boolean) => guardAutoscale(vm,emptyClock(),policy,now,
    {stopGuard:()=>({ok,line:'sim'}),cloudState:()=>null},costOrder(root,now)).candidates[0];
  expect(candidate(false)).toMatchObject({allowed:false,due:true});
  expect(candidate(true)).toMatchObject({allowed:true,action:'stop',host});
},30000);
