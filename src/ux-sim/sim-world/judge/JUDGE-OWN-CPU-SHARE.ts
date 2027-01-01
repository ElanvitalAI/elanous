// 12-29: the scheduler's job held about a hundred processes that wanted 7 to 10 cores and got 2; the judge's reader read 34 pull requests a minute there and 212 in
// another job. Here launchd is a stand-in at the launcher's own boundary; the policy, the launcher, the stop and the loop's lock are the ones that run.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveLauncher } from '../../../loops/trigger-cli.js';
import type { LaunchRow } from '../../../loops/trigger-launch.js';
import type { OwnGroupDeps } from '../../../loops/tick-own-group.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { stopTick, tickAlive } from '../../../loops/tick-process.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const LOOPS = ['judge-butler', 'review-loop-agent', 'train-manager-agent', 'land-graph', 'dsp-agent'];
const until = async (done: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (!done() && Date.now() < end) await Bun.sleep(25); return done(); };

/** launchd: one process per label, gone from `print` when nobody holds the job, and nothing starts again by itself. */
function launchd() {
  const jobs = new Map<string, { pid: number; startedAt: string }>(), files: Array<{ path: string; text: string }> = [];
  const state = { refuse: false };
  const deps: OwnGroupDeps = { platform: 'darwin', sleep: () => Bun.sleep(5), launchctl: ([verb, target, file]) => {
    const job = jobs.get(target!);
    if (verb === 'print') return job ? { status: 0, stdout: tickAlive(job.pid, job.startedAt) ? `\tpid = ${job.pid}\n` : '\tlast exit code = 0\n', stderr: '' } : { status: 113, stdout: '', stderr: 'no job' };
    if (verb === 'bootout') { jobs.delete(target!); return { status: 0, stdout: '', stderr: '' }; }
    if (state.refuse) return { status: 5, stdout: '', stderr: 'Bootstrap failed: 5: Input/output error' };
    const text = readFileSync(file!, 'utf8'); files.push({ path: file!, text });
    const argv = [.../<key>ProgramArguments<\/key><array>(.*?)<\/array>/s.exec(text)![1]!.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]!);
    const child = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: 'ignore' }); child.unref();
    jobs.set(`${target}/${/<key>Label<\/key><string>([^<]*)/.exec(text)![1]!}`, { pid: child.pid!, startedAt: new Date().toISOString() });
    return { status: 0, stdout: '', stderr: '' };
  } };
  return { deps, jobs, files, state };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-OWN-CPU-SHARE', title: 'The loops that judge, review and land have a CPU share of their own and never run twice at once',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'state'), trace = join(ctx.universeRoot, 'trace'), wrong: string[] = [];
    mkdirSync(state, { recursive: true, mode: 0o700 });
    // The round of the loop: it takes the loop's own lock and works until the file `stop` is there. A round that finds the lock taken says so and ends.
    const install = (build: string) => {
      const root = join(ctx.universeRoot, build); mkdirSync(join(root, 'bin'), { recursive: true });
      writeFileSync(join(root, 'bin', 'elanous.mjs'), `import { appendFileSync, existsSync } from 'node:fs';
const { runLockedTick } = await import(${JSON.stringify(join(REPO, 'src/kit/tick-lock/locked-tick.ts'))});
const run = process.argv[process.argv.indexOf('run-launch') + 1], say = what => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ run, build: ${JSON.stringify(build)}, what }) + '\\n');
const said = await runLockedTick(${JSON.stringify(join(state, 'lock-'))} + run.split('@')[0], async () => { say('works'); while (!existsSync(${JSON.stringify(join(state, 'stop-'))} + run)) await Bun.sleep(20); return { at: new Date().toISOString() }; });
say(said.skipped ? 'lock taken' : 'ended');\n`);
      return root;
    };
    const mac = launchd(), first = install('build-1'), one = liveLauncher(first, state, mac.deps), started: Array<{ pid: number; pidStartedAt: string }> = [];
    const row = (graphId: string, runId: string): LaunchRow => ({ graphId, graphPath: join(first, 'graph.yaml'), runId, window: '2026-12-29T00:00:00Z', attempt: 1, launchKey: runId, startedAt: new Date().toISOString(),
      timeoutSec: 60, status: 'running', pid: null, pidStartedAt: null, endedAt: null, error: null, inputJson: '{}' });
    const start = async (launcher: typeof one, graph: string, run: string) => { const p = await launcher.start(row(graph, run)) as { pid: number; pidStartedAt: string }; started.push(p); return p; };
    const said = (run: string) => (existsSync(trace) ? readFileSync(trace, 'utf8') : '').split('\n').filter(Boolean).map(l => JSON.parse(l) as { run: string; what: string }).filter(x => x.run === run).map(x => x.what).join();
    const works = async (run: string) => { if (!await until(() => said(run) !== '')) wrong.push(`${run}: nothing started`); };
    const end = async (run: string, p: { pid: number; pidStartedAt: string }) => { writeFileSync(join(state, `stop-${run}`), ''); if (!await until(() => !tickAlive(p.pid, p.pidStartedAt))) wrong.push(`${run}: did not end`); };
    try {
      const stages = tickLoadPolicy(undefined, { stateRoot: state }).stages;
      for (const graph of LOOPS) {
        const run = `${graph}@1`, before = mac.jobs.size, p = await start(one, graph, run); await works(run);
        if (mac.jobs.size !== before + 1 || ![...mac.jobs.values()].some(j => j.pid === p.pid)) wrong.push(`${graph} runs in the scheduler's job`);
        if (stages.get(graph)?.max !== 1) wrong.push(`${graph} may have ${stages.get(graph)?.max} rounds at once`);
        if (graph !== 'judge-butler') await end(run, p);
      }
      // An install swaps the build while a round works: the new build's round starts, finds the loop's lock taken and does nothing.
      const two = liveLauncher(install('build-2'), state, mac.deps), swapped = 'judge-butler@swap';
      await start(two, 'judge-butler', swapped);
      if (!await until(() => said(swapped) === 'lock taken')) wrong.push(`after the install two rounds worked at once (${said(swapped) || 'nothing said'})`);
      // The owner stops the round: it is gone, and nothing starts it again. The next window starts one.
      const running = started[0]!, count = mac.files.length;
      one.stop(running.pid, running.pidStartedAt); if (!await until(() => !tickAlive(running.pid, running.pidStartedAt))) wrong.push('a round that its owner stopped went on');
      await Bun.sleep(200);
      if (mac.files.length !== count) wrong.push('a stopped round came back by itself');
      const next = await start(two, 'judge-butler', 'judge-butler@next'); await works('judge-butler@next');
      if (said('judge-butler@next') !== 'works') wrong.push(`after the stop the next round did not work (${said('judge-butler@next')})`);
      await end('judge-butler@next', next);
      // Headquarters starts again: launchd knows none of these jobs, and no file is left that would start one.
      mac.jobs.clear();
      for (const f of mac.files) {
        if (f.path.startsWith(join(homedir(), 'Library')) || existsSync(f.path)) wrong.push(`a job file stays at ${f.path}`);
        if (/KeepAlive|StartInterval|StartCalendar|WatchPaths/.test(f.text)) wrong.push('a job file asks launchd to start the loop again');
      }
      const booted = await start(two, 'judge-butler', 'judge-butler@boot'); await works('judge-butler@boot');
      if (said('judge-butler@boot') !== 'works' || mac.jobs.size !== 1) wrong.push('after a restart the first round did not run once in a job of its own');
      await end('judge-butler@boot', booted);
      // launchd refuses: the round runs all the same, once, in the scheduler's job.
      mac.state.refuse = true; const jobs = mac.jobs.size;
      const refused = await start(two, 'judge-butler', 'judge-butler@refused'); await works('judge-butler@refused');
      if (said('judge-butler@refused') !== 'works' || mac.jobs.size > jobs) wrong.push(`launchd refused and the round did not run once (${said('judge-butler@refused')})`);
      await end('judge-butler@refused', refused);
      ctx.recorder.event('own-share', { jobs: mac.files.length, trace: readFileSync(trace, 'utf8').trim().split('\n').length });
    } finally { for (const p of started) stopTick(p.pid, p.pidStartedAt); }
    return wrong.length ? simWorldFailure(wrong.join('\u2028')) : { ok: true };
  },
}];
