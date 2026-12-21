// No process lifecycle changes. setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { buildOverlapMap, loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { loadLivenessPolicy } from '../../../kit/pin-liveness/index.js';
import { opsNumber, policiesDir, resolveOpsValues, withOpsValuesText } from '../../../kit/ops-values/reader.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { goalsWanted, parseFleetConductorPolicyText } from '../../../kit/fleet-conductor/index.js';
import { foldStageTable } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, writeTable } from '../../../kit/stage-capacity/live.js';
import { cellDoor, parseOwner, requireChecklistContract, type ChecklistAddInput } from '../../../release-loop/checklist.js';

const goals = 'fleet-conductor.yaml#board.goals_per_tick_max', extra = 'fleet-conductor.yaml#capacity.ask.max_extra';
let root: string;
afterEach(() => rmSync(root,{recursive:true,force:true}));
function scene() {
  root = mkdtempSync(join(tmpdir(),'lever-'));
  const start = Date.now(), cells: ChecklistAddInput[] = [];
  const map = buildOverlapMap([],loadOverlapPolicy(),loadLivenessPolicy(),start,()=>[]);
  const ctx = { input:{vars:{stateRoot:root}}, nodeInput:{operation:'gather'}, outputs:{} };
  const tick = async (minute: number, running = 22, lands = 2, room = 8) => {
    const now = start + minute*60000;
    const table = foldStageTable({ reviewers: [], claimable: 1553, handsWorking: running, handsLive: running,
      idleWithWork: 0, submitsPerHour: 0, pregateGreensPerHour: 0, pregateRedsPerHour: 0,
      pregateWaiting: 0, pregateRoom: room, reviewRequestsPerHour: 0, reviewResultsPerHour: 0,
      trainTakenPerHour: 0, landsPerHour: lands, flow: { impl: { queue: 1553, running }, pregate: { running: 0 } },
      window: { taken: 0, landed: 0, reviewResults: 0, reviewPassed: 0, pregateDone: 0,
        pregateGreen: 0, submits: 0, handsWorkingMean: running } },50,loadStageCapacity(undefined,undefined,root),now);
    writeTable(root, table);
    const g = await runFlowNode(ctx,now,{map,version:null,unmeasured:[]},(_,cell)=>cells.push(cell));
    if (!('recipe' in g)) throw Error('Missing council recipe');
    return g.recipe;
  };
  return { tick, cells, rows:()=>resolveOpsValues(root).rows.filter(r => r.key !== 'fleet-conductor.yaml#mix.stage_share') };
}
test('TC opens impl supply into idle pregate and keeps measured growth', async () => {
  const {tick, rows} = scene();
  const batch = () => goalsWanted({hostSlots:[60],queued:0,landsLastHour:2,landTarget:50},
    parseFleetConductorPolicyText(withOpsValuesText('fleet-conductor.yaml',
      readFileSync(join(policiesDir(),'fleet-conductor.yaml'),'utf8'),{stateRoot:root}))).want;
  const before = batch(), initialRunning = 22;
  expect(await tick(0,22,2,0)).toMatchObject({status:'clear'});
  expect(await tick(1)).toMatchObject({stage:'impl',status:'applied',landedPerHour:2,target:50});
  expect(rows()[0]).toMatchObject({by:'TC',key:goals,value:48});
  expect(typeof rows()[0]?.until).toBe("string");
  expect(opsNumber(goals,root)).toBe(48);
  const running = initialRunning + batch() - before;
  expect(running).toBeGreaterThan(initialRunning);
  expect(await tick(20,running)).toMatchObject({status:'waiting'});
  expect(await tick(21,running)).toMatchObject({status:'kept',successRatio:1,dwellMin:20});
  expect(rows()[0]?.until).toBeNull();
},30000);
test('guard regression restores prior value, next lever wins and ranks first on recurrence', async () => {
  const {tick,rows} = scene();
  await setOpsValue({key:goals,value:25,by:'OP',why:'seed'}, {stateRoot:root});
  await tick(0);
  await tick(20,25,1);
  expect(opsNumber(goals,root)).toBe(25);
  expect(opsNumber(extra,root)).toBe(10);
  expect(await tick(40,27,2)).toMatchObject({successRatio:0.5});
  await setOpsValue({key:extra,value:3,by:'OP',why:'reset'}, {stateRoot:root});
  await tick(60);
  expect(rows().find(r=>r.key===extra)?.value).toBe(10);
  expect(opsNumber(goals,root)).toBe(25);
},30000);
test('three flat windows revert and route one structural cell to the stage owner', async () => {
  const {tick,cells,rows} = scene();
  for (const m of [0,20,40,60,80]) await tick(m);
  expect(rows()).toHaveLength(0);
  expect(cells).toHaveLength(1);
  parseOwner(cells[0]!.owner!);
  requireChecklistContract(cells[0]!.contract);
  cellDoor(cells[0]!, 'add');
  expect(failures(root)).toMatchObject([{owner:JSON.parse(cells[0]!.body!).stageOwner,cell:cells[0]!.id,verdict:'STRUCTURAL'}]);
},30000);
test('newer operator revision survives a failed trial', async () => {
  const {tick} = scene();
  await tick(0);
  await setOpsValue({key:goals,value:31,by:'OP',why:'intervention'},{stateRoot:root});
  expect(await tick(20)).toMatchObject({status:'superseded'});
  expect(opsNumber(goals,root)).toBe(31);
},30000);
test('spot step requires current Guardian facts below money-ledger pace', async () => {
  const {tick,rows} = scene();
  const previous = process.env.ELANOUS_SEAT_STATE;
  process.env.ELANOUS_SEAT_STATE = root;
  try {
    for (const [key,value] of [[goals,48],[extra,10],['fleet-conductor.yaml#mix.feature_share',0.33],
      ['stage-slots.yaml#stages.impl.remote_lane.unmeasured_slots_per_host',8]] as const) {
      expect((await setOpsValue({key,value,by:'OP',why:'at boundary'},{stateRoot:root})).ok).toBeTrue();
    }
    const dir = join(root,'RES/graph-state/spot-workers');
    mkdirSync(dir,{recursive:true});
    const facts = (monthSpendUsd:number) => writeFileSync(join(dir,'facts.json'),JSON.stringify({
      at:new Date().toISOString(),monthSpendUsd,runRateUsd:1,hoursLeft:1 }));
    facts(Number.MAX_SAFE_INTEGER);
    expect(await tick(1)).toMatchObject({status:'bounded'});
    expect(rows()).toHaveLength(4);
    facts(0);
    expect(await tick(2)).toMatchObject({status:'applied'});
    expect(rows().find(r=>r.by==='TC')).toMatchObject({key:'guardian-spot-workers/fleet.yaml#scale_up.step_max',value:10});
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SEAT_STATE;
    else process.env.ELANOUS_SEAT_STATE = previous;
  }
},30000);
