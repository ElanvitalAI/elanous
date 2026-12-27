import { test, expect, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { requestReview, fileReviewLedgerStore, loadReviewStagePolicy } from '../../../kit/stage-ledger/review.js';
import { gather, runFlowNode } from '../../../kit/flow-council/node.js';
import { buildOverlapMap, loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { loadLivenessPolicy } from '../../../kit/pin-liveness/index.js';
import { readRuntimePins } from '../../../kit/lane-pins/index.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';

const graph = 'graphs/triggers/flow-council.yaml';
const now = Date.parse('2026-12-21T13:07:00Z'), at = new Date(now).toISOString();
let root: string;
afterEach(() => rmSync(root,{recursive:true,force:true}));
function world() {
  root = mkdtempSync(join(tmpdir(),'flow-council-'));
  return { vars:{ stateRoot:root } };
}
function seed(file:string, data:string) {
  mkdirSync(dirname(join(root,file)),{recursive:true});
  writeFileSync(join(root,file),data);
}
test('TC receives the ranked agenda and routes decisions through LAND and RECOVERY',async () => {
  const input = world();
  const prs = [11,12,13,14,15,16];
  seed('land-graph/train/hq-lane.queue','12|ready\n11|ready\n');
  seed('land-graph/ledger.jsonl',prs.map(pr => JSON.stringify({at,pr,head:'h'+pr,event:'refused',cls:'merge-conflict'})).join('\n'));
  seed('failure-inbox.jsonl','{"id":"a","status":"new","line":"Gate failed"}\n{"id":"b","status":"closed"}');
  const io = {store:fileReviewLedgerStore(root),policy:loadReviewStagePolicy().policy!};
  for (const pr of prs) requestReview(io,{pr,head:'a'.repeat(40),actor:'REVIEW',via:'review-loop'},new Date(now-pr*60000));
  const map = buildOverlapMap(prs.map(pr => ({id:'pr:'+pr,pr,head:'h'+pr,stage:'landing-queue',files:['hot.ts'],evidence:[{source:'push',atMs:now}]})),
    loadOverlapPolicy(),loadLivenessPolicy(),now,() => ['hot.ts']);
  const facts = gather(root,now,{map,version:null,unmeasured:[]});
  expect(facts.blocked).toHaveLength(5);
  expect(facts.overlap).toHaveLength(5);
  expect(facts.failures.map(f => f.id)).toEqual(['a']);
  expect(facts.waiting.map(r => r.pr)).toEqual([16,15,14,13,12]);
  for (const choice of ['land-order','pre-rebase']) {
    const run = await runGraph(join(process.cwd(),graph),{input,quiet:true,deps:{root,
      runBash:async (command,opts) => {
        expect(command).toContain('flow-council/node.ts');
        const ctx = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!,'utf8'));
        const result = ctx.nodeInput.operation === 'gather' ? gather(root,now,{map,version:null,unmeasured:[]}) : await runFlowNode(ctx,now,undefined,undefined,undefined,undefined,
          { listPrs:async () => { throw Error('inventory unavailable'); }, prNow:async () => null,
            git:() => ({status:1,stdout:'',stderr:'git unavailable'}), post:() => {} });
        return {stdout:JSON.stringify(result),stderr:'',exitCode:0};
      },
      callLLM:async prompt => {
        expect(prompt).toContain('Gate failed');
        return JSON.stringify({choice,rationale:'Resolve the queued conflict',confidence:1});
      }
    }});
    expect(run.status).toBe('done');
  }
  expect(readRuntimePins(root,now)[0]?.prs).toEqual([12,11]);
  expect(readRepairWake(root)?.prs[0]).toMatchObject({pr:11,head:'h11',freshness:true});
  const rows = readFileSync(join(root,'flow-council/decisions.jsonl'),'utf8').trim().split('\n').map(l => JSON.parse(l));
  expect(rows.map(r => r.owner)).toEqual(['LAND','RECOVERY']);
  expect(rows[0].deadline).toBe('2026-12-21T13:30:00.000Z');
},30000);
test('a catch-watch hit queues one live ad-hoc meeting between cron windows',() => {
  const input = world(), db = openTriggerRegistry(root);
  try {
    const decl = readTriggerDecl(graph,process.cwd());
    expect(decl).toMatchObject({owner:'TC',cron:'*/30 * * * *'});
    registerTrigger(db,decl,{now:new Date(now)});
    const ctx = {input,nodeInput:{operation:'watch'},outputs:{}};
    seed('loop-agents/fed-auditor/catch/ticks.jsonl',JSON.stringify({at,active:['Train stalled:land']}));
    runFlowNode(ctx,now);
    runFlowNode(ctx,now+60000);
    expect(db.query("SELECT stage,reason FROM graph_trigger_fires WHERE graph_id='flow-council'").all()).toEqual([{stage:'live',reason:'Train stalled:land'}]);
    const refusal = {at,pr:17,event:'refused',cls:'merge-conflict',why:'own-file hunks left: hot.ts'};
    seed('land-graph/ledger.jsonl',Array(3).fill(JSON.stringify(refusal)).join('\n'));
    seed('land-graph/smart-merge.jsonl',Array(5).fill(JSON.stringify({at:now,outcome:'card',conflictFiles:[]})).join('\n'));
    runFlowNode(ctx,now+120000);
    expect(db.query("SELECT reason FROM graph_trigger_fires ORDER BY window").all().at(-1)).toEqual({reason:'dirty:17, hot:hot.ts, merge-rate'});
  } finally { db.close(); }
});
test('a deferred flow decision is recorded as one unexecuted decision', () => {
  const input = world();
  const map = buildOverlapMap([], loadOverlapPolicy(), loadLivenessPolicy(), now, () => []);
  const agenda = gather(root, now, { map, version: null, unmeasured: ['overlap not measured'] });
  const result = runFlowNode({ input, nodeInput: { operation: 'act' }, outputs: { gather: agenda, chair: { choice: 'defer', rationale: 'Insufficient evidence' } } }, now);
  expect(result).toMatchObject({ outcome: 'ok', kind: 'defer' });
  const lines = readFileSync(join(root, 'flow-council/decisions.jsonl'), 'utf8').trim().split('\n');
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0]!)).toMatchObject({ kind: 'defer', owner: 'TC', executed: false, rationale: 'Insufficient evidence', target: {} });
});
test('retrying the same deferred decision does not append it twice', () => {
  const input = world();
  const map = buildOverlapMap([], loadOverlapPolicy(), loadLivenessPolicy(), now, () => []);
  const agenda = gather(root, now, { map, version: null, unmeasured: ['overlap not measured'] });
  const ctx = { runId: 'same-meeting', input, nodeInput: { operation: 'act' }, outputs: { gather: agenda, chair: { choice: 'defer', rationale: 'Insufficient evidence' } } };
  expect(runFlowNode(ctx, now)).toMatchObject({ outcome: 'ok' });
  rmSync(join(root, 'flow-council/last-tick.json'));
  expect(runFlowNode(ctx, now + 1000)).toMatchObject({ outcome: 'ok' });
  const path = join(root, 'flow-council/decisions.jsonl');
  expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(1);
  expect(runFlowNode({ ...ctx, runId: 'different-meeting' }, now)).toMatchObject({ outcome: 'ok' });
  expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(2);
});
test('concurrent retries of one deferred meeting leave one record', async () => {
  const input = world();
  const map = buildOverlapMap([], loadOverlapPolicy(), loadLivenessPolicy(), now, () => []);
  const agenda = gather(root, now, { map, version: null, unmeasured: ['overlap not measured'] });
  const ctx = { runId: 'concurrent-meeting', input, nodeInput: { operation: 'act' }, outputs: { gather: agenda, chair: { choice: 'defer' } } };
  const module = new URL('../../../kit/flow-council/node.ts', import.meta.url).href;
  const code = `import {runFlowNode} from ${JSON.stringify(module)}; await runFlowNode(${JSON.stringify(ctx)}, ${now});`;
  const children = [1, 2].map(() => Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' }));
  expect(await Promise.all(children.map(child => child.exited))).toEqual([0, 0]);
  expect(readFileSync(join(root, 'flow-council/decisions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
}, 30000);
