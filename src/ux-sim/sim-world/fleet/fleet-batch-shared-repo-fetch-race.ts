import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { syncBaseWithRemote, type GitRunner } from '../../../git-fs/worktree.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FLEET-BATCH-SHARED-REPO-FETCH-RACE';

type WorkerInput = { repo: string; branch: string; trace: string; delay: number; ready?: string };
if (!isMainThread && workerData) {
  const { repo, branch, trace, delay, ready } = workerData as WorkerInput;
  const runner: GitRunner = (args) => {
    if (ready && args[0] === 'rev-parse' && args[1] === '--git-common-dir') writeFileSync(ready, 'ready');
    if (args[0] === 'fetch') {
      appendFileSync(trace, 'start\n');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (args[0] === 'fetch') appendFileSync(trace, 'end\n');
    return { status: result.status, signal: result.signal, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
  try { parentPort?.postMessage(syncBaseWithRemote(repo, branch, false, runner)); }
  catch (error) { parentPort?.postMessage({ error: String(error) }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Shared shallow repository fetches are serialized',
  async run(ctx) {
    const source = join(ctx.universeRoot, 'source');
    const repo = join(ctx.universeRoot, 'repo.git');
    const trace = join(ctx.universeRoot, 'fetch-trace');
    mkdirSync(source, { recursive: true });
    const git = (cwd: string, ...args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    git(source, 'init', '-q');
    git(source, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'base');
    const branch = git(source, 'branch', '--show-current');
    const other = 'sim-other';
    git(source, 'checkout', '-qb', other);
    git(source, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'other');
    git(source, 'checkout', '-q', branch);
    git(ctx.universeRoot, 'clone', '-q', '--bare', `file://${source}`, repo);
    writeFileSync(join(repo, 'shallow'), `${git(repo, 'rev-parse', 'HEAD')}\n`);
    const policy = await import('../../../worker/fleet-batch.js');
    const delay = policy.loadFleetBatchPolicy().pollMs;
    const run = (branch: string, ready?: string) => new Promise<unknown>((resolve, reject) => {
      const worker = new Worker(import.meta.filename, { workerData: { repo, branch, trace, delay, ready } satisfies WorkerInput });
      worker.once('message', resolve);
      worker.once('error', reject);
    });
    const results = await Promise.all([run(branch), run(other)]);
    const events = readFileSync(trace, 'utf8').trim().split('\n');
    writeFileSync(join(repo, 'shallow'), `${git(repo, 'rev-parse', 'HEAD')}\n`);
    const lock = join(repo, 'elanous-fetch-coalesce', 'repository-fetch.lock');
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'live' }));
    utimesSync(lock, new Date(0), new Date(0));
    const ready = join(ctx.universeRoot, 'live-contender-ready');
    const liveResult = run(branch, ready);
    const deadline = Date.now() + delay;
    while (!existsSync(ready) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, delay / 10));
    await new Promise((resolve) => setTimeout(resolve, delay));
    const livePreserved = existsSync(ready) && existsSync(lock) && readFileSync(trace, 'utf8').trim().split('\n').length === events.length;
    rmSync(lock, { recursive: true });
    const liveFinished = await liveResult;
    writeFileSync(join(repo, 'shallow'), `${git(repo, 'rev-parse', 'HEAD')}\n`);
    mkdirSync(lock);
    const dead = spawnSync(process.execPath, ['-e', "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({pid: process.pid, token: 'dead'}))", join(lock, 'owner.json')], { encoding: 'utf8' });
    if (dead.status !== 0) throw new Error(`owner process failed: ${dead.stderr}`);
    utimesSync(lock, new Date(0), new Date(0));
    const recovered = await run(other);
    ctx.recorder.event(id, { results, events, livePreserved, liveFinished, recovered });
    const ok = livePreserved && (liveFinished as { freshness?: string }).freshness === 'remote-synced'
      && (recovered as { freshness?: string }).freshness === 'remote-synced' && !existsSync(lock) && JSON.stringify(events) === JSON.stringify(['start', 'end', 'start', 'end'])
      && results.every((value, index) => (value as { freshness?: string; checkout?: string }).freshness === 'remote-synced'
        && (value as { checkout?: string }).checkout === git(source, 'rev-parse', index === 0 ? branch : other));
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ results, events, livePreserved, liveFinished, recovered }), reason: 'Shared fetches overlapped or failed' };
  },
}];
