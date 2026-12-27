// Real pool keeper and retire collector, with a guest SSH transport and git repositories inside the universe.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { livePool } from '../../../res-graphs/spot-workers.js';
import { poolWorld } from './spot-warm-pool-lend-clean-return.js';
import type { SimWorldScenario } from '../types.js';

export const scene: SimWorldScenario = {
  id: 'LENT-SPOT-GIVES-WORK-BACK-FIRST', title: 'A lent spot returns work before reuse',
  async run({ universeRoot }) {
    const p = poolWorld(universeRoot), bad: string[] = [], calls: string[] = [];
    const check = (name: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
    const root = join(universeRoot, 'collection'), home = join(root, 'home'), repo = join(home, 'repo'), bin = join(root, 'bin'), hq = join(root, 'hq.git');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    mkdirSync(repo, { recursive: true }); mkdirSync(bin, { recursive: true });
    git(root, 'init', '--bare', '-q', 'origin.git'); git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'base'), 'base'); git(repo, 'add', 'base'); git(repo, 'commit', '-qm', 'base');
    git(repo, 'remote', 'add', 'origin', join(root, 'origin.git')); git(repo, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', '--bare', 'origin.git', hq);
    writeFileSync(join(repo, 'commit-result'), 'commit payload'); git(repo, 'add', 'commit-result'); git(repo, 'commit', '-qm', 'only on spot');
    const commit = git(repo, 'rev-parse', 'HEAD'); writeFileSync(join(repo, 'file-result'), 'file payload');
    let mode: 'unread' | 'offline' | 'working' | 'normal' = 'unread', hqOnline = true;
    let writer: ChildProcess | undefined;
    const ssh = async (_host: string, script: string, _ms: number, input = '') => {
      if (mode === 'offline') return { status: 255, stdout: '', stderr: 'unreachable', startMs: 0, endMs: 0 };
      if (mode === 'unread') return { status: 0, stdout: script.startsWith('RETIRE_MODE=ask') ? 'asked\n' : `unread ${repo}\nsaved 0 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n`, stderr: '', startMs: 0, endMs: 0 };
      // Advance only the real writer's observed age past the guard's 60-second threshold.
      writeFileSync(join(bin, 'ps'), mode === 'working' ? `#!/bin/sh\n/bin/ps "$@" | awk -v pid=${writer!.pid} '$1 == pid {$3 = 61} {print}'\n` : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', input, maxBuffer: 1 << 26, env: { ...process.env, HOME: home, RETIRE_ROOTS: home, RETIRE_TMP: '', PATH: bin + delimiter + process.env.PATH } });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', startMs: 0, endMs: 0 };
    };
    try {
      const host = await p.warm(); check('first loan', p.start(host, 'job-1'), null);
      await p.warm();
      const other = p.live().filter(h => h !== host);
      check('fleet builds two distinct ready devices', other.length, 1);
      check('fleet lends the second device independently', other.map(h => p.start(h, 'job-other')), [null]);
      p.end(host, 'job-1');
      const keep = async () => {
        const d = p.deps(), original = d.pool!;
        const ports = { ...original,
          save: livePool(p.w.root, repo, universeRoot, d.policy, { step_timeout_s: 30 } as Parameters<typeof livePool>[4], { ssh, hqRepo: () => hqOnline ? hq : join(root, 'unreachable-hq') }).save,
          clean: async (h: string, seal?: string) => {
            calls.push('clean');
            const heldCommit = spawnSync('git', ['--git-dir=' + hq, 'cat-file', '-t', commit], { encoding: 'utf8' });
            check('HQ has commit before clean', heldCommit.status === 0 && heldCommit.stdout.trim() === 'commit', true);
            const refs = git(hq, 'for-each-ref', '--format=%(objectname)', 'refs/op-keep/spot').split('\n');
            check('HQ has file before clean', refs.some(sha => { const r = spawnSync('git', ['--git-dir=' + hq, 'show', `${sha}:file-result`], { encoding: 'utf8' }); return r.status === 0 && r.stdout === 'file payload'; }), true);
            return original.clean!(h, seal);
          },
        };
        await p.w.walk('warm-pool-keeper', { ...d, pool: ports });
      };
      p.w.tick(3); await keep();
      const row = () => JSON.parse(readFileSync(join(p.w.root, 'spot-workers', 'pool.json'), 'utf8'))[host];
      check('unread folder is named', row().stuck?.includes(repo), true);
      check('unread prevents second loan', typeof p.start(host, 'job-2'), 'string');
      check('unread prevents clean', calls.includes('clean'), false);
      mode = 'offline'; p.w.tick(3); await keep(); check('offline prevents clean', calls.includes('clean'), false);
      check('offline retains known folder', row().stuck?.includes(repo), true);
      check('offline prevents second loan', typeof p.start(host, 'job-2'), 'string');
      const writing = join(repo, 'actively-writing');
      writer = spawn(process.execPath, ['-e', "const fs = require('node:fs'); setInterval(() => fs.appendFileSync('actively-writing', 'x'), 20)"], { cwd: repo, stdio: 'ignore' });
      let before = 0;
      for (let i = 0; i < 50 && !before; i++) { await new Promise(resolve => setTimeout(resolve, 20)); try { before = readFileSync(writing).length; } catch { /* writer starting */ } }
      await new Promise(resolve => setTimeout(resolve, 100));
      check('real process continues writing in the work folder', before > 0 && readFileSync(writing).length > before && writer.exitCode === null, true);
      const during = readFileSync(writing).length;
      mode = 'working'; p.w.tick(3); await keep();
      check('writing continues during collection and blocks clean', writer.exitCode === null && readFileSync(writing).length > during && !calls.includes('clean'), true);
      if (writer.exitCode === null) { const exited = new Promise<void>(resolve => writer!.once('exit', () => resolve())); writer.kill(); await exited; }
      writer = undefined;
      mode = 'normal'; hqOnline = false; p.w.tick(3); await keep(); check('unreachable HQ prevents clean', calls.includes('clean'), false);
      check('unreachable HQ prevents second loan', typeof p.start(host, 'job-2'), 'string');
      hqOnline = true; p.w.tick(3); await keep();
      const commitAtHq = spawnSync('git', ['--git-dir=' + hq, 'cat-file', '-t', commit], { encoding: 'utf8' });
      check('commit held by HQ', commitAtHq.status === 0 && commitAtHq.stdout.trim() === 'commit', true);
      const kept = git(hq, 'for-each-ref', '--format=%(objectname)', 'refs/op-keep/spot').split('\n');
      check('unshipped file held by HQ', kept.some(sha => { const r = spawnSync('git', ['--git-dir=' + hq, 'show', `${sha}:file-result`], { encoding: 'utf8' }); return r.status === 0 && r.stdout === 'file payload'; }), true);
      check('clean follows save', calls.at(-1), 'clean'); check('next loan', p.start(host, 'job-2'), null);
      return bad.length ? { ok: false, diff: bad.join(' | ') } : { ok: true };
    } finally { writer?.kill(); p.w.restoreEnv(); }
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scene];
