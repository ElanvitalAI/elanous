import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hqInit, hqWork } from '../../../hq/seats.js';
import { dispatchHeavyCheck, GATE_REMOTE_DEFAULTS, type GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-PUSH-CHECK-MISSING',
    title: 'HQ worktree pushes require a green remote check for the exact HEAD',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'hq-push-check-'));
      const origin = join(root, 'origin.git');
      const seed = join(root, 'seed');
      const mirror = join(root, 'mirror.git');
      const home = join(root, 'home');
      const hqRoot = join(root, 'elanous-hq');
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
      };
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

      execFileSync('git', ['init', '-q', '--bare', origin], { env });
      execFileSync('git', ['init', '-q', '--bare', mirror], { env });
      execFileSync('git', ['init', '-q', '-b', 'main', seed], { env });
      git(seed, 'config', 'user.name', 'SimKit');
      git(seed, 'config', 'user.email', 'simkit@example.invalid');
      writeFileSync(join(seed, 'README.md'), 'init\n');
      git(seed, 'add', '-A');
      git(seed, 'commit', '-qm', 'init');
      git(seed, 'remote', 'add', 'origin', origin);
      git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');

      const prevCwd = process.cwd();
      process.chdir(seed);
      try {
        hqInit({ root: hqRoot, home });
      } finally {
        process.chdir(prevCwd);
      }

      const work = hqWork('new', 'TC', 'push-check', { root: hqRoot });
      const wt = work.path;
      git(wt, 'config', 'user.name', 'SimKit');
      git(wt, 'config', 'user.email', 'simkit@example.invalid');

      const repoGit = join(hqRoot, 'repo.git');
      const worktreeConfigCheck = spawnSync('git', ['--git-dir', repoGit, 'config', '--get', 'extensions.worktreeConfig'], { env, encoding: 'utf8' });
      const bareConfig = git(repoGit, 'config', '--get', 'core.bare');

      const commitFile = (name: string, content: string) => {
        writeFileSync(join(wt, name), content);
        git(wt, 'add', '-A');
        git(wt, 'commit', '-qm', `update ${name}`);
        return git(wt, 'rev-parse', 'HEAD');
      };

      const push = () => {
        const r = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/work/TC-push-check'], { cwd: wt, env, encoding: 'utf8' });
        return {
          status: r.status,
          hasCommand: r.stderr.includes('bun run scripts/ci-typecheck-changed.ts --remote'),
        };
      };

      const runRemote = async (remoteRc: number) => {
        const runner: GateRemoteRunner = {
          local(cmd, args, cwd, options) {
            const localArgs = cmd === 'git' && args[0] === 'push' ? [...args.slice(0, 2), mirror, ...args.slice(3)] : args;
            const r = spawnSync(cmd, localArgs, { cwd, env: { ...options?.env, ...env, ELANOUS_HQ_GATE_TARGET: options?.env?.ELANOUS_HQ_GATE_TARGET ? mirror : undefined }, encoding: 'utf8' });
            return { rc: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
          },
          ssh(_host, script) {
            if (script.includes('__GATE_REMOTE_RC=')) {
              return remoteRc === 0
                ? { rc: 0, stdout: '[tsc-gate] PASS\n', stderr: '\n__GATE_REMOTE_RC=0\n' }
                : { rc: 1, stdout: '', stderr: 'error TS2322\n__GATE_REMOTE_RC=1\n' };
            }
            return { rc: 0, stdout: '', stderr: '' };
          },
        };
        return dispatchHeavyCheck(
          {
            tool: 'ci-typecheck-changed',
            repo: wt,
            flags: { local: false, remote: 'msb1' },
            explicitRemoteOnly: true,
            noLocalFallback: true,
            remoteArgv: ['bun', 'run', 'scripts/ci-typecheck-changed.ts', '--local'],
            runLocal: () => 1,
          },
          {
            runner,
            settings: { ...GATE_REMOTE_DEFAULTS, enabled: true, host: 'msb1' },
            env,
            load1: 0.5,
            write: { out: () => {}, err: () => {} },
          },
        );
      };

      const head1 = commitFile('a.ts', 'export const a = 1;\n');
      const uncheckedPush = push();
      const redCheckRc = await runRemote(1);
      const afterRedPush = push();
      const greenCheckRc = await runRemote(0);
      const gateRef = spawnSync('git', ['--git-dir', mirror, 'rev-parse', `refs/elanous/gate/${head1}`], { env, encoding: 'utf8' });
      const checkedPush = push();
      const remoteAfterFirst = git(origin, 'rev-parse', 'refs/heads/work/TC-push-check');

      const head2 = commitFile('b.ts', 'export const b = 2;\n');
      const newHeadPush = push();
      const greenCheck2Rc = await runRemote(0);
      const newHeadCheckedPush = push();
      const remoteAfterSecond = git(origin, 'rev-parse', 'refs/heads/work/TC-push-check');

      const actual = {
        worktreeConfigSet: worktreeConfigCheck.status === 0,
        bareConfig,
        uncheckedPush,
        redCheckRc,
        afterRedPush,
        greenCheckRc,
        gateRefMatches: gateRef.status === 0 && gateRef.stdout.trim() === head1,
        checkedPush,
        firstHeadMatches: remoteAfterFirst === head1,
        newHeadPush,
        greenCheck2Rc,
        newHeadCheckedPush,
        secondHeadMatches: remoteAfterSecond === head2,
      };
      ctx.recorder.event('hq.push-check', actual);

      const expected = {
        worktreeConfigSet: false,
        bareConfig: 'true',
        uncheckedPush: { status: 1, hasCommand: true },
        redCheckRc: 1,
        afterRedPush: { status: 1, hasCommand: true },
        greenCheckRc: 0,
        gateRefMatches: true,
        checkedPush: { status: 0, hasCommand: false },
        firstHeadMatches: true,
        newHeadPush: { status: 1, hasCommand: true },
        greenCheck2Rc: 0,
        newHeadCheckedPush: { status: 0, hasCommand: false },
        secondHeadMatches: true,
      };

      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return simWorldFailure('Unexpected HQ push check behavior', JSON.stringify(actual));
      }
      return { ok: true };
    },
  },
];
