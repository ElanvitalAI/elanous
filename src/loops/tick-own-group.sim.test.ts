import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnTick } from './tick-process.js';
import { tickLoadPolicy } from './tick-load.js';
import { loopCronLogPath } from './loop-log.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A small install whose program writes one line for every start, and a launchd that starts what the job file says. */
function world(launchd: { refuse?: boolean; lateAnswer?: boolean; mute?: boolean; stuck?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'own-group-')); dirs.push(dir);
  mkdirSync(join(dir, 'bin')); const root = join(dir, 'state'); mkdirSync(root, { mode: 0o700 });
  const starts = join(dir, 'starts');
  writeFileSync(join(dir, 'bin', 'elanous.mjs'),
    `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(starts)}, JSON.stringify({ argv: process.argv.slice(2), secret: process.env.ELANOUS_TEST_TOKEN ?? null, root: process.env.ELANOUS_STATE_DIR }) + '\\n'); await Bun.sleep(400);`);
  const jobs = new Map<string, { pid: number; done: boolean }>(); const files: string[] = [];
  const said = (status: number | null, stdout = '', stderr = '') => ({ status, stdout, stderr });
  const launchctl = ([verb, target, file]: string[]) => {
    const label = target!.split('/').at(-1)!;
    if (verb === 'print') {
      if (launchd.mute) return said(null);
      const job = jobs.get(label);
      return !job ? said(113, '', 'Could not find service') : said(0, job.done || launchd.stuck ? '\tlast exit code = 0\n' : `\tpid = ${job.pid}\n`);
    }
    if (verb === 'bootout') { if (!launchd.stuck) jobs.delete(label); return said(0); }
    if (launchd.refuse) return said(5, '', 'Bootstrap failed: 5: Input/output error');
    const text = readFileSync(file!, 'utf8'); files.push(text);
    const strings = (part: string) => [...part.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]!);
    const cmd = strings(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/s.exec(text)![1]!);
    const env = Object.fromEntries([...text.matchAll(/<key>([A-Z_]+)<\/key><string>([^<]*)<\/string>/g)].map(m => [m[1]!, m[2]!]));
    const child = spawn(cmd[0]!, cmd.slice(1), { env, detached: true, stdio: 'ignore' });
    const job = { pid: child.pid!, done: false }; child.on('exit', () => { job.done = true; });
    jobs.set(/<key>Label<\/key><string>([^<]*)/.exec(text)![1]!, job);
    return launchd.lateAnswer ? said(null) : said(0);
  };
  const run = (id: string) => spawnTick(dir, root, ['run-launch', id], 'guardian-spot-watch', { platform: 'darwin', launchctl, sleep: () => Bun.sleep(1) });
  const started = async () => {
    await Bun.sleep(700);
    return existsSync(starts) ? readFileSync(starts, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { argv: string[]; secret: string | null; root: string }) : [];
  };
  const log = () => { const f = loopCronLogPath('graph-trigger-tick', root); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
  return { run, started, jobs, files, log, root };
}

describe('TICK-OWN-CPU-GROUP', () => {
  test('the shipped policy gives it to the watches and the guardian, the desk, the fleet, the healing, and to the loops that review, land and judge only', () => {
    const { stages } = tickLoadPolicy();
    const own = [...stages].filter(([, s]) => s.ownCpuGroup);
    expect(new Set(own.map(([, s]) => s.name))).toEqual(new Set(['urgent', 'desk', 'facts', 'refill', 'ship', 'fleet', 'chair', 'clashes', 'survival', 'registry', 'readiness', 'meter', 'heal', 'capacity_critical', 'spot_end',
      'judge', 'review', 'lead', 'land', 'dsp']));
    expect(own.map(([id]) => id)).toContain('guardian-spot-watch');
    expect(stages.get('guardian-spot-watch')!.max).toBe(1);
    expect([...stages].filter(([, s]) => s.name === 'facts').map(([id, s]) => [id, s.max])).toEqual([['guardian', 1]]);
    expect(own.filter(([, s]) => s.name === 'desk').map(([id]) => id)).toEqual(['gate-desk-agent', 'gate-desk']);
  });

  test('a round runs in a job of its own, once; the next round takes the ended job\'s place', async () => {
    process.env.ELANOUS_TEST_TOKEN = 'not-for-the-job-file';
    try {
      const w = world();
      const first = await w.run('r1');
      expect(first.pid).toBe([...w.jobs.values()][0]!.pid);
      expect((await w.started()).map(s => s.argv)).toEqual([['loop', 'trigger', 'run-launch', 'r1', '--state-root', w.root]]);
      expect((await w.started())[0]).toMatchObject({ secret: null, root: w.root });
      expect(w.files.join()).not.toContain('not-for-the-job-file');
      await w.run('r2');
      expect((await w.started()).map(s => s.argv[3])).toEqual(['r1', 'r2']);
      expect(w.jobs.size).toBe(1);
      expect(w.log()).toBe('');
    } finally { delete process.env.ELANOUS_TEST_TOKEN; }
  });

  test('launchd refuses the job: the round still runs, once, and one line says why', async () => {
    const w = world({ refuse: true });
    await w.run('r1');
    expect((await w.started()).map(s => s.argv[3])).toEqual(['r1']);
    expect(w.log().trim().split('\n')).toHaveLength(1);
    expect(w.log()).toContain('launchd refused the job: Bootstrap failed: 5');
  });

  test('the line cannot be written: the round still runs', async () => {
    const w = world({ refuse: true }); chmodSync(w.root, 0o777);
    await w.run('r1');
    expect((await w.started()).map(s => s.argv[3])).toEqual(['r1']);
  });

  test('launchd started the job and answered too late: the round does not run a second time', async () => {
    const w = world({ lateAnswer: true });
    const p = await w.run('r1');
    expect(p.pid).toBe([...w.jobs.values()][0]!.pid);
    expect((await w.started()).map(s => s.argv[3])).toEqual(['r1']);
  });

  test('launchd holds a job it does not explain: no second start', async () => {
    const w = world({ stuck: true });
    await expect(w.run('r1')).rejects.toThrow('not started a second time');
    expect((await w.started()).map(s => s.argv[3])).toEqual(['r1']);
  });

  test('launchctl does not answer at all: the round runs the ordinary way', async () => {
    const w = world({ mute: true });
    await w.run('r1');
    expect((await w.started()).map(s => s.argv[3])).toEqual(['r1']);
    expect(w.log()).toContain('launchctl did not answer');
  });
});
