import { Worker } from 'node:worker_threads';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { windowsPython, type WindowsPythonRun } from '../../../platform/windows-uv.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RUNNER-WINDOWS-STAGING-OWNERSHIP',
  title: 'Staging sweep preserves active workers and user data',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const parent = join(home, '.local', 'share', 'elanous', 'python');
    const uv = join(parent, 'uv', '0.12.18', 'uv.exe');
    mkdirSync(dirname(uv), { recursive: true });
    writeFileSync(uv, 'uv');
    const host = { home, env: { NODE_ENV: 'test' as const, LANG: 'en', PATH: '', XDG_DATA_HOME: join(home, '.local', 'share') }, exists: existsSync };
    const run: WindowsPythonRun = (cmd, args) => {
      if (cmd === uv && args[0] === '--version') return { code: 0, stdout: 'uv 0.12.18' };
      if (cmd === uv && args[0] === 'venv') return { code: 1, stdout: '' };
      return cmd === uv ? { code: 0, stdout: '' } : null;
    };
    const refused: typeof rmSync = () => { throw Object.assign(new Error('held'), { code: 'EPERM' }); };
    const initial = windowsPython({ ...host, run, removeStaging: refused }).repair();
    if (initial.ok || !initial.warning) return simWorldFailure('expected failed repair with retained staging');
    const stages = readdirSync(parent).filter(name => name.startsWith('.venv-staging-') && !name.endsWith('.lock'));
    if (stages.length !== 1) return simWorldFailure(`expected one owned stage; observed ${stages.length}`);
    const stage = join(parent, stages[0]!);
    const user = join(parent, '.venv-staging-userdata');
    mkdirSync(user);
    writeFileSync(join(user, 'payload'), 'user data');
    writeFileSync(user + '.lock', '');
    const module = join(import.meta.dir, '../../../platform/windows-uv-lock.ts');
    const file = join(home, 'worker.ts');
    writeFileSync(file, `import { parentPort, workerData } from 'node:worker_threads'; import { lockStage } from ${JSON.stringify(module)}; const release = lockStage(workerData, false); if (!release) throw new Error('lock failed'); parentPort!.postMessage('ready'); parentPort!.once('message', () => { release(); parentPort!.close(); });`);
    const worker = new Worker(file, { workerData: stage });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('worker lock timed out')), 5000);
        worker.once('error', reject);
        worker.once('message', message => { clearTimeout(timer); message === 'ready' ? resolve() : reject(new Error('worker lock failed')); });
      });
      windowsPython({ ...host, run: () => null }).repair();
      if (!existsSync(stage)) return simWorldFailure('expected active worker stage to survive');
      if (!existsSync(join(user, 'payload')) || readFileSync(join(user, 'payload'), 'utf8') !== 'user data') return simWorldFailure('expected user data to survive');
      const exited = new Promise<void>(resolve => worker.once('exit', () => resolve()));
      worker.postMessage('release');
      await exited;
      windowsPython({ ...host, run: () => null }).repair();
      if (existsSync(stage) || existsSync(stage + '.lock')) return simWorldFailure('expected inactive owned stage and lock to be removed');
      windowsPython({ ...host, run: () => null }).repair();
      if (!existsSync(join(user, 'payload')) || readFileSync(join(user, 'payload'), 'utf8') !== 'user data') return simWorldFailure('expected repeated cleanup to preserve user data');
      ctx.recorder.event('staging-ownership.checked', { active: 'preserved', inactive: 'removed', user: 'preserved' });
      return { ok: true };
    } finally {
      await worker.terminate();
    }
  },
}];
