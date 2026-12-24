// Real Nexus doors and runner over an isolated 300-graph ledger; count successful ledger reads.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RUN-FOUND-BY-NAME', title: 'a named graph run is found by its file name',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'named-run'), base = join(root, 'graph-runs');
    const fail = (why: string, got: unknown) => simWorldFailure(`${why}: ${JSON.stringify(got)}`);
    const put = (graphId: string, runId: string, value: unknown) => {
      const dir = join(base, graphId); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${runId}.json`), typeof value === 'string' ? value : JSON.stringify(value));
    };
    const state = (graphId: string, runId: string) => ({ graphId, runId, status: 'done', startedAt: '2026-01-01T00:00:00Z', path: [], nodes: [], executed: 0 });
    for (let g = 0; g < 300; g++) for (let r = 0; r < 10; r++) {
      const graph = `g${g}`, run = `r${g}-${r}`; put(graph, run, state(graph, run));
    }
    put('g0', 'same', state('g0', 'same')); put('g1', 'same', state('g1', 'same'));
    put('g0', 'suffix.decision', state('g0', 'suffix.decision'));
    put('g0', 'prefix-one', state('g0', 'prefix-one')); put('g1', 'prefix-two', state('g1', 'prefix-two'));
    put('g0', 'bad', '{'); put('g0', 'wrong', state('g0', 'different'));
    put('g0', 'r0-0.json.1.decision', { nodeId: state('g0', 'r0-0').runId, decision: 'approved', decidedAt: '2026-01-01' });
    const repo = resolve(import.meta.dir, '../../../..');
    const runner = pathToFileURL(join(repo, 'src/graph-runner/runner.ts')).href;
    const feed = pathToFileURL(join(repo, 'src/nexus/api/graph-run-feed.ts')).href;
    const events = pathToFileURL(join(repo, 'src/nexus/api/graph-run-events.ts')).href;
    const cli = pathToFileURL(join(repo, 'src/graph-runner/graph-cli.ts')).href;
    const script = `import {findGraphRuns,listGraphRuns} from ${JSON.stringify(runner)};
import {handleGraphRunFeed} from ${JSON.stringify(feed)};
import {handleGraphRunEvents} from ${JSON.stringify(events)};
import {registerGraphCommands} from ${JSON.stringify(cli)};
import {Command} from 'commander';
import * as fs from 'node:fs';
import {spyOn} from 'bun:test';
const root=${JSON.stringify(root)}, op=process.argv[1], reads=[];
const read=fs.readFileSync;
spyOn(fs,'readFileSync').mockImplementation((...args)=>{ const value=read(...args); const name=String(args[0]); if(op!=='edges' && name.startsWith(root+'/graph-runs/') && name.endsWith('.json')) reads.push(name); return value; });
let out;
if(op==='one') out=findGraphRuns({graphId:'g0',runId:'r0-0'},root);
if(op==='feed') out=await handleGraphRunFeed('GET','/v1/graphs/g0/run-feed',{root}).json();
if(op==='event') { const u=new URL('http://example.invalid/v1/graph-runs/same/events'); const r=handleGraphRunEvents(new Request(u),u,root); out={status:r.status,body:await r.json()}; }
if(op==='exact') out=findGraphRuns({runId:'r0-0'},root);
if(op==='cli' || op==='cli-ambiguous') { const errors=[]; console.error=(...args)=>errors.push(args.join(' ')); const program=new Command().exitOverride(); registerGraphCommands(program,{root}); await program.parseAsync(['node','elanous','graph','runs','status',op==='cli'?'r0-0':'prefix','--json']); out={errors,exit:process.exitCode}; process.exitCode=0; }
if(op==='edges') { const f=(x)=>findGraphRuns(x,root); const all=listGraphRuns(root); out={missing:f({graphId:'g0',runId:'missing'}),bad:f({graphId:'g0',runId:'bad'}),wrong:f({graphId:'g0',runId:'wrong'}),invalid:f({runId:'../x'}),suffix:f({runId:'suffix.decision'}),prefix:f({runId:'prefix-',prefix:true}),same:f({runId:'same'}), graph:f({graphId:'g0'}), old:all.runs.filter(x=>x.graphId==='g0').map(x=>x.runId), oldBad:all.unreadable}; }
console.log(JSON.stringify({value:out,opened:reads}));`;
    const call = (op: string): { value: any; opened: string[] } => {
      const output = execFileSync(process.execPath, ['-e', script, op], { encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024 });
      return JSON.parse(output.trim().split('\n').at(-1)!);
    };
    const one = call('one'); if (one.value.runs.length !== 1 || one.opened.length !== 1) return fail('known pair did not read one ledger', one.opened.length);
    const feedResult = call('feed'); if (feedResult.value.runs.length !== 13 || feedResult.value.unreadable !== 2 || feedResult.opened.length !== 16 || feedResult.opened.some(x => !x.includes('/g0/'))) return fail('graph feed read outside its graph', { rows: feedResult.value.runs.length, unreadable: feedResult.value.unreadable, reads: feedResult.opened.length });
    const exact = call('exact'); if (exact.value.runs.length !== 1 || exact.opened.length !== 1) return fail('exact id read unrelated ledgers', exact.opened.length);
    const cliResult = call('cli'); if (cliResult.value.exit || cliResult.opened.length !== 1) return fail('CLI exact status read unrelated ledgers', cliResult.opened.length);
    const ambiguous = call('cli-ambiguous'); if (ambiguous.value.exit !== 1 || !ambiguous.value.errors.join(' ').includes('ambiguous run id') || ambiguous.opened.length !== 2) return fail('CLI prefix was not refused as ambiguous', ambiguous.value);
    const event = call('event'); if (event.value.status !== 409 || event.opened.length !== 2) return fail('duplicate id was not refused by events door', { value: event.value, reads: event.opened.length });
    const edge = call('edges').value;
    if (edge.missing.runs.length || edge.missing.unreadable || edge.bad.unreadable !== 1 || edge.wrong.unreadable !== 1 || edge.invalid.runs.length || edge.suffix.runs.length !== 1 || edge.prefix.runs.length !== 2 || edge.same.runs.length !== 2 || edge.graph.unreadable !== 2 || JSON.stringify(edge.graph.runs.map((x: {runId:string}) => x.runId)) !== JSON.stringify(edge.old) || edge.oldBad !== 2) return fail('lookup edge or listing equivalence', edge);
    ctx.recorder.event('graph.named-run', { one: one.opened.length, graph: feedResult.opened.length, exact: exact.opened.length, duplicate: event.opened.length });
    return { ok: true };
  },
}];
