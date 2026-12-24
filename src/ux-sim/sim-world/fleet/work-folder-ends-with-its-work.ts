// The installed command, real Git, an isolated origin and isolated worktrees; lsof is a test double.
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-FOLDER-ENDS-WITH-ITS-WORK', title: 'A job folder ends only when GitHub has its clean idle work',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), remote = join(root, 'remote.git'), bin = join(root, 'bin');
    mkdirSync(repo, { recursive: true }); mkdirSync(bin, { recursive: true });
    const policy = join(root, 'facts.json');
    writeFileSync(policy, JSON.stringify({ hosts: { [hostname().split('.')[0]!]: { paid: true, paidApproved: true, roles: ['hand'], health: 'healthy' } } }));
    const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: join(root, 'state'), RESOURCE_FACTS_POLICY: policy,
      PATH: `${bin}:${process.env.PATH}`, SIM_ORIGIN: remote, SIM_ROOT: root, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
    // Without /proc (macOS) the real lsof answers.
    const lsof = join(bin, 'lsof'); if (existsSync('/proc')) writeFileSync(lsof, `#!/usr/bin/env bun
import { readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
const proc=join('/', 'proc');
for (const pid of readdirSync(proc)) if (/^\\d+$/.test(pid)) {
 try { const cwd=readlinkSync(join(proc,pid,'cwd')); if (cwd.startsWith(process.env.SIM_ROOT+'/')) console.log('n'+cwd); } catch {}
}
`, { mode: 0o755 });
    const cli = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
    const invoke = (...args: string[]) => spawnElanousSync(['--config-dir', join(root, 'config'), 'hand', 'workspace', ...args], {
      bin: cli, cwd: repo, env, stateDir: join(root, 'state'), encoding: 'utf8', timeout: 30_000,
    }) as SpawnSyncReturns<string>;
    const call = (cmd: string, args: string[], cwd = repo) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
    const git = (cwd: string, ...args: string[]) => { const r = call('git', args, cwd); if (r.status !== 0) throw Error(`git ${args[0]}: ${r.stderr}`); return r.stdout.trim(); };
    git(root, 'init', '--bare', remote); git(repo, 'init', '-b', 'main'); git(repo, 'remote', 'add', 'origin', remote);
    writeFileSync(join(repo, '.gitignore'), '.env\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base'); git(repo, 'push', 'origin', 'main');
    const paths: string[] = [];
    for (let i = 0; i < 7; i++) {
      let path: string;
      if (i === 0) {
        const r = invoke('take', 'main', '--hq-root', root);
        if (r.status !== 0) return simWorldFailure('take did not enter the real CLI', `${r.stdout}\n${r.stderr}`);
        path = r.stdout.trim().split('\n').at(-1)!;
      } else {
        path = join(root, `job-${i}`); git(repo, 'worktree', 'add', '--detach', path, 'main');
      }
      paths.push(path);
      writeFileSync(join(path, 'work'), `work ${i}\n`); git(path, 'add', 'work'); git(path, 'commit', '-m', `work ${i}`);
      if (i !== 2) git(path, 'push', 'origin', `HEAD:refs/heads/job-${i}`);
    }
    const record = readFileSync(join(repo, '.git', 'hand-jobs.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    if (record.length !== 1 || record[0].seat !== userInfo().username || record[0].purpose !== 'work on main' || !record[0].at) return simWorldFailure('take did not record who, what and when', JSON.stringify(record));
    writeFileSync(join(paths[1]!, 'unsaved'), 'unsaved'); writeFileSync(join(paths[3]!, '.env'), 'private');
    git(paths[5]!, 'update-index', '--assume-unchanged', 'work'); writeFileSync(join(paths[5]!, 'work'), 'hidden');
    git(paths[6]!, 'update-index', '--skip-worktree', 'work'); writeFileSync(join(paths[6]!, 'work'), 'hidden');
    const shell = spawn('sh', ['-c', 'cd "$1"; exec sleep 120', 'scene', paths[4]!], { cwd: root, env, stdio: 'ignore' });
    // The process has time to stand in the tree before the CLI asks lsof/ps.
    await new Promise(r => setTimeout(r, 200));
    try {
      const expected = ['removed', 'unsaved', 'GitHub', 'ignored', 'process', 'hidden', 'hidden'];
      for (let i = 0; i < paths.length; i++) {
        const r = invoke('done', paths[i]!); const text = `${r.stdout}${r.stderr}`;
        if ((i === 0 ? r.status !== 0 || existsSync(paths[i]!) : r.status === 0 || !existsSync(paths[i]!)) || !text.includes(expected[i]!))
          return simWorldFailure(`case ${i} did not produce ${expected[i]}`, `exit=${r.status} ${text}`);
      }
      ctx.recorder.event('simkit.metric', { removed: 1, kept: 6 });
      return { ok: true };
    } finally { shell.kill(); }
  },
}];
