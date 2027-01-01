import { test, expect, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { openTriggerRegistry, readTriggerDecl } from '../../../loops/trigger-registry.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { loadFleetConductorPolicy, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { home, json, observeFleet } from '../../../kit/supply-refill/depth.js';
import { rosterNode } from '../../../kit/supply-refill/roster.js';
import { simCellContract } from '../fleet/cell-contract.js';

const graph = 'graphs/triggers/supply-refill.yaml', working = '9.9.23';
const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
let root:string;
afterEach(() => {
  if (prev) setElanousConfigDir(prev,source); else resetElanousConfigDir();
  rmSync(root,{recursive:true,force:true});
});
function world() {
  root = mkdtempSync(join(tmpdir(),'supply-'));
  setElanousConfigDir(root);
  const dir = join(root,'loop-agents/fleet-conductor');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'ledger.json'),'{"goals":{},"batches":{},"pregates":{}}');
  return dir;
}
async function refill(scheduled:string[] = []) {
  return runGraph(join(process.cwd(),graph),{input:{vars:{stateRoot:root}},quiet:true,deps:{root,
    runBash:async (command,opts) => {
      expect(command).toContain('supply-refill/roster.ts');
      const ctx = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!,'utf8'));
      const result = await rosterNode(ctx,{working,scheduled},async cells => { for (const cell of cells) cell.contract = simCellContract(cell.id); });
      return {stdout:JSON.stringify(result),stderr:'',exitCode:0};
    }}});
}
test('drained board and empty next board → OP backlog → real next fleet placement',async () => {
  const dir = world(), db = openTriggerRegistry(root), launched:string[] = [];
  const decl = readTriggerDecl(graph,process.cwd());
  expect(decl.cron).toBe('2-59/10 * * * *');
  const blocked = {id:'WAIT',title:'Wait',priority:'P1',status:'yellow',contract:simCellContract('WAIT'),predecessors:['BUSY']};
  const ports:ConductorPorts = {
    boards:()=>[working], throughput:()=>({lands:0,target:30}), roster:()=>['WAIT','BUSY'],
    boardList:()=>[blocked,{...blocked,id:'BUSY',predecessors:[],writer:{seat:'hand',at:new Date().toISOString()}},...listChecklist(working).items],
    boardSet:()=>true, brain:async()=>null, hosts:()=>['sim'], accountPin:()=>({account:null,why:'sim'}),
    launch:(_h,_b,goals)=>{launched.push(...goals.map(g => g.id));return {ok:true,detail:'ok'};},
    readBatch:()=>null,pregateStart:()=>({ok:true,detail:'sim'}),pregatePoll:()=>null,prView:()=>null,prReady:()=>false,mail:()=>false,
  };
  const tick = async (runId:string) => {
    const d = {runId,dir,ports,policy:loadFleetConductorPolicy(),now:new Date()};
    for (const op of ['read','route','write','verify','place','report']) await runConductorNode(op,d);
  };
  await tick('drained');
  expect(json(join(home(root),'tick.json')).placeable).toBe(0);
  expect(db.query("SELECT stage FROM graph_trigger_fires WHERE graph_id='supply-refill'").all()).toEqual([{stage:'live'}]);
  db.close();
  mkdirSync(join(root,'op'),{recursive:true});
  writeFileSync(join(root,'op/backlog.jsonl'),JSON.stringify({id:'RESTORE-QUEUE',title:'Restore queue src/kit/supply-refill/roster.ts',done:'Queue admits work on the next tick',priority:'P0'}));
  if (!process.env.MUTATE_NO_REFILL) expect((await refill(['9.9.24'])).status).toBe('done');
  await tick('next');
  expect(launched).toEqual(['RESTORE-QUEUE']);
  expect(json(join(home(root),'verified.json'))).toMatchObject({count:1,ok:true,sources:{'RESTORE-QUEUE':'OP backlog'}});
},30000);
test('floor met is a no-op. Idle and depth alarms are strict and route through the inbox',async () => {
  const dir = world(), t = Date.now();
  async function report(min:number,placeable:number) {
    const now = new Date(t+min*60000);
    writeFileSync(join(dir,'candidates.json'),JSON.stringify({run:String(min),at:now.toISOString(),boards:[working],capacity:{freeHosts:1},
      supply:{read:true,depth:{placeable,main:150,reserve:100,must:50,basics:166,features:84}},skipped:{busy:22},rosterBlocked:['predecessor']}));
    await observeFleet(root,dir,String(min),now,placeable === 40 ? 0 : 1);
  }
  await report(0,40);
  expect((await refill()).status).toBe('done');
  expect(json(join(home(root),'ledger.jsonl'))).toBeNull();
  for (let m=1;m<=20;m++) await report(m,40);
  expect(failures(root)).toHaveLength(0);
  await report(21,40);
  expect(failures(root)[0]?.evidence).toContain('predecessor');
  await sweepFailures(root,t+21*60000);
  expect(failures(root)[0]?.owner).toBe('SUPPLY');
  for (let m=22;m<=37;m++) await report(m,1);
  expect(failures(root)[0]?.count).toBe(1);
  await report(38,1);
  expect(failures(root)[0]?.count).toBe(2);
},30000);
