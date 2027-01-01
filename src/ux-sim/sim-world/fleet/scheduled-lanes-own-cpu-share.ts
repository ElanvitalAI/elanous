// Isolated launchd substitute at the real liveLauncher boundary.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { liveLauncher } from '../../../loops/trigger-cli.js';
import { stopTick, tickAlive } from '../../../loops/tick-process.js';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { claimLaunch, finishLaunch, listLaunches, recordLaunchPid, type LaunchRow } from '../../../loops/trigger-launch.js';
import type { OwnGroupDeps } from '../../../loops/tick-own-group.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const expected = ['survival', 'facts', 'registry', 'readiness', 'desk', 'chair', 'urgent', 'meter', 'heal', 'capacity_critical', 'fleet', 'refill', 'ship', 'spot_end', 'clashes', 'judge', 'review', 'lead', 'land', 'dsp'].sort();
const six = ['meter', 'heal', 'readiness', 'registry', 'survival', 'capacity_critical'];
const check = (b: unknown, text: string) => { if (!b) throw new Error(text); };
const wait = async (p: () => boolean, timeoutMs = 2000) => { const until = Date.now() + timeoutMs; while (Date.now() < until && !p()) await Bun.sleep(20); return p(); };

class Launchd {
  calls: string[][] = [];
  jobs = new Map<string, ChildProcess>();
  children: ChildProcess[] = [];
  mode: 'ok' | 'error-taken' | 'late-taken' | 'refuse' = 'ok';
  pending = 0;
  deps: OwnGroupDeps = { platform: 'darwin', sleep: async () => {}, launchctl: args => {
    this.calls.push(args);
    const [op, name] = args;
    if (op === 'print') {
      const job = this.jobs.get(name!);
      if (this.pending > 0 && job) { this.pending--; return { status: 3, stdout: '', stderr: 'not visible yet' }; }
      return job ? { status: 0, stdout: `pid = ${job.pid}`, stderr: '' } : { status: 3, stdout: '', stderr: 'no job' };
    }
    if (op === 'bootout') { this.jobs.delete(name!); return { status: 0, stdout: '', stderr: '' }; }
    if (this.mode === 'refuse') return { status: 5, stdout: '', stderr: 'device refused' };
    const xml = readFileSync(args[2]!, 'utf8');
    const label = /<key>Label<\/key><string>([^<]+)/u.exec(xml)?.[1];
    check(label, 'no job label');
    const values = [...(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(xml)?.[1] ?? '').matchAll(/<string>([\s\S]*?)<\/string>/gu)]
      .map(m => m[1]!.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'"));
    check(values.length > 0, 'missing program arguments');
    const child = spawn(values[0]!, values.slice(1), { detached: true, stdio: 'ignore' }); child.unref(); this.children.push(child);
    this.jobs.set(`${name}/${label}`, child);
    if (this.mode === 'late-taken') this.pending = 3;
    return { status: this.mode === 'error-taken' ? 5 : 0, stdout: '', stderr: 'answer late' };
  } };
  close() { for (const p of this.children) if (p.pid) { try { process.kill(-p.pid, 'SIGKILL'); } catch {} } }
}

function row(graphId: string, graphPath: string, runId = graphId): LaunchRow {
  return { graphId, graphPath, runId, window: '2026-12-01T12:00:00.000Z', attempt: 1, launchKey: `${graphId}@w#1`,
    startedAt: new Date().toISOString(), timeoutSec: 60, status: 'running', pid: null, pidStartedAt: null, endedAt: null, error: null, inputJson: '{}' };
}
function setup(base: string) {
  const root = join(base, 'install'), state = join(base, 'state'), trace = join(base, 'starts');
  mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(state, { recursive: true, mode: 0o700 }); // the loop log refuses a folder others can write (umask 002)
  writeFileSync(join(root, 'bin', 'elanous.mjs'), `import {appendFileSync} from 'node:fs';\nconst id=process.argv[process.argv.indexOf('run-launch')+1]; const state=process.argv[process.argv.indexOf('--state-root')+1]; appendFileSync(${JSON.stringify(trace)}, JSON.stringify({args:process.argv, marker:process.env.ELANOUS_TICK_NO_RESIDENT})+'\\n');\nif(id.startsWith('resident-')) { const {openTriggerRegistry}=await import(${JSON.stringify(join(repo, 'src/loops/trigger-registry.ts'))}); const {serveTicks}=await import(${JSON.stringify(join(repo, 'src/loops/resident-tick.ts'))}); const db=openTriggerRegistry(state); await Bun.sleep(300); await serveTicks(db,state,id,(run,result,count)=>appendFileSync(${JSON.stringify(trace)}, JSON.stringify({report:run,status:result.status,count,result})+'\\n'),async()=>{}); db.close(); } else setTimeout(()=>{},120000);`);
  const device = new Launchd(); const launcher = liveLauncher(root, state, device.deps);
  return { root, state, trace, device, launcher };
}
function decl(id: string): TriggerDecl {
  return { graphId: id, file: `graphs/triggers/${id}.yaml`, owner: 'SIM-OWNER', cron: '* * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${id}.json` }, goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'SCHEDULED-LANES-OWN-CPU-SHARE', title: 'Scheduled lanes own their CPU share', async run(ctx) {
      const { root, state, trace, device, launcher } = setup(ctx.universeRoot);
      const spawned: Array<{ pid: number; pidStartedAt: string }> = [];
      try {
        const raw = parse(readFileSync(join(repo, 'graphs/policies/tick-spawn.yaml'), 'utf8'));
        const stages = raw.stage_shares as Record<string, { graphs: string[]; max_children: number; own_cpu_group?: boolean }>;
        const actual = Object.entries(stages).filter(([, x]) => x.own_cpu_group).map(([k]) => k).sort();
        check(JSON.stringify(actual) === JSON.stringify(expected), `own lanes differ: ${actual}`);
        const policy = tickLoadPolicy(undefined, { stateRoot: state });
        for (const lane of expected) {
          const id = stages[lane]!.graphs[0]!; const before = device.children.length;
          const p = await launcher.start(row(id, join(root, 'g.yaml'))); spawned.push(p);
          check(device.children.length === before + 1 && p.pid === device.children.at(-1)!.pid, `${lane} did not start through launchd`);
        }
        check(device.calls.every(c => !c.join(' ').includes('nexus')), 'unrelated job touched');
        for (const [mode, graph] of [['error-taken', 'flow-council'], ['late-taken', 'fed-observe']] as const) {
          device.mode = mode; const before = device.children.length;
          const p = await launcher.start(row(graph, join(root, 'g.yaml'), mode)); spawned.push(p);
          check(device.children.length === before + 1 && p.pid === device.children.at(-1)!.pid, `${mode}: taken job started twice or was lost`);
        }
        device.close(); device.jobs.clear(); device.mode = 'refuse';
        const p = await launcher.start(row('host-readiness', join(root, 'g.yaml'), 'fallback')); spawned.push(p);
        check(await wait(() => existsSync(trace) && readFileSync(trace, 'utf8').includes('fallback')), 'fallback did not start');
        const records = readFileSync(trace, 'utf8').trim().split('\n').map(x => JSON.parse(x));
        check(records.some(x => x.marker === '1'), 'fallback child was not marked one-round');
        const logs = loopCronLogPath('graph-trigger-tick', state);
        check(existsSync(logs) && readFileSync(logs, 'utf8').includes('device refused'), 'fallback reason missing');
        // Actually run serveTicks: a failed group start must finish its first
        // successful graph and exit instead of retaining a shared CPU group.
        const residentState = join(state, 'resident-proof'); const residentDb = openTriggerRegistry(residentState);
        try {
          const graphPath = join(root, 'graphs/triggers/resident-proof.yaml'); mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
          writeFileSync(join(root, 'graphs/triggers/recipes.yaml'), '{}\n');
          writeFileSync(graphPath, 'graph_id: resident-proof\nversion: 1\nloop:\n  from_agent: true\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
          const residentLauncher = liveLauncher(root, residentState, device.deps);
          for (const [runId, graphId] of [['resident-shared', 'host-readiness'], ['resident-control', 'sim-ordinary']] as const) {
            const launch = row(graphId, graphPath, runId); check(claimLaunch(residentDb, launch), `claim ${runId}`);
            const started = await residentLauncher.start(launch); check(started.pid && started.pidStartedAt, `start ${runId}`);
            recordLaunchPid(residentDb, runId, started.pid, started.pidStartedAt); spawned.push({ pid: started.pid, pidStartedAt: started.pidStartedAt });
            check(await wait(() => existsSync(trace) && readFileSync(trace, 'utf8').includes(`\"report\":\"${runId}\"`), 12_000), `${runId} did not complete its first graph`);
            const report = readFileSync(trace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).find(item => item.report === runId);
            check(report?.status === 'done' && report.count === 1, `${runId} first graph failed: ${JSON.stringify(report)}`);
            const workers = () => residentDb.query("SELECT name FROM sqlite_master WHERE name='tick_workers'").get()
              ? residentDb.query<{ graph: string }, []>('SELECT graph FROM tick_workers').all() : [];
            if (runId === 'resident-shared') {
              check(await wait(() => !tickAlive(started.pid!, started.pidStartedAt!), 5000), 'shared fallback stayed resident');
              check(workers().length === 0, 'shared fallback offered a resident slot');
            } else {
              check(await wait(() => workers().some(w => w.graph === graphId), 5000), 'ordinary control did not stay resident');
            }
          }
        } finally { residentDb.close(); }
        const graph = 'stage-meter'; const path = join(root, 'graphs/triggers', `${graph}.yaml`);
        mkdirSync(join(root, 'graphs/triggers'), { recursive: true }); writeFileSync(path, `graph_id: ${graph}\n`);
        const db = openTriggerRegistry(state); const other = openTriggerRegistry(state); const t = Date.parse('2026-12-01T12:00:00Z');
        try {
          registerTrigger(db, decl(graph), { now: new Date(t - 60_000) });
          const testLauncher = { ...launcher, root, timeouts: { defaultSec: 300, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 30 }, alive: () => true };
          const deps: TriggerTickDeps = { now: () => new Date(t), vars: { stateRoot: state, seatState: state }, tickStages: policy.stages,
            runGraph: async () => { throw new Error('unexpected in-process run'); }, postCard: async () => 'card', scheduleAction: async () => {}, launcher: testLauncher };
          await Promise.all([tickTriggers(db, deps), tickTriggers(other, deps)]);
          check(listLaunches(db, { graphId: graph }).length === 1, 'same window launched more than once');
        } finally { other.close(); db.close(); }
        device.close(); device.jobs.clear();
        // Saturate each lane at its shipped max with live registry rows, then release one.
        for (const lane of six) {
          const id = stages[lane]!.graphs[0]!; const cap = stages[lane]!.max_children;
          const graphPath = join(root, 'graphs/triggers', `${id}.yaml`); writeFileSync(graphPath, `graph_id: ${id}\n`);
          const dbState = join(state, `sat-${lane}`); const sat = openTriggerRegistry(dbState);
          try {
            const laneMap = new Map(policy.stages); const real = laneMap.get(id); check(real, `missing policy ${id}`);
            for (let i = 0; i < cap; i++) {
              const fixture = `fixture-${lane}-${i}`; laneMap.set(fixture, real!);
              const seed = row(fixture, graphPath, fixture); seed.startedAt = new Date(t - 30_000).toISOString();
              check(claimLaunch(sat, seed), `cannot seed ${fixture}`); recordLaunchPid(sat, fixture, process.pid, seed.startedAt);
            }
            registerTrigger(sat, decl(id), { now: new Date(t - 60_000) });
            let now = t;
            const satLauncher = { ...launcher, root, timeouts: { defaultSec: 300, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 30 }, alive: () => true };
            const deps: TriggerTickDeps = { now: () => new Date(now), vars: { stateRoot: dbState, seatState: dbState }, tickStages: laneMap, tickLimit: 20,
              runGraph: async () => { throw new Error('unexpected in-process run'); }, postCard: async () => 'card', scheduleAction: async () => {}, launcher: satLauncher };
            await tickTriggers(sat, deps);
            check(listLaunches(sat, { graphId: id }).length === 0, `${lane} exceeded ${cap} slots`);
            finishLaunch(sat, `fixture-${lane}-0`, 'done', new Date(t).toISOString());
            now += 60_000; device.mode = 'ok';
            await tickTriggers(sat, deps);
            const launched = listLaunches(sat, { graphId: id });
            check(launched.length === 1, `${lane} did not fill released slot`);
            if (launched[0]?.pid && launched[0].pidStartedAt) spawned.push({ pid: launched[0].pid, pidStartedAt: launched[0].pidStartedAt });
          } finally { sat.close(); }
        }
        const ordinary = await launcher.start(row('sim-ordinary', join(root, 'g.yaml'), 'ordinary')); spawned.push(ordinary);
        check(await wait(() => existsSync(trace) && readFileSync(trace, 'utf8').includes('ordinary')), 'ordinary start missing');
        const all = readFileSync(trace, 'utf8').trim().split('\n').map(x => JSON.parse(x));
        check(all.some(x => x.args?.includes('ordinary') && !x.marker), 'ordinary was marked one-round');
        return { ok: true };
      } catch (e) { return simWorldFailure(String(e)); }
      finally { for (const p of spawned) stopTick(p.pid, p.pidStartedAt); device.close(); }
    } },
];
