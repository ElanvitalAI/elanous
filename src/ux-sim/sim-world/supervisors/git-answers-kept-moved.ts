import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHqGitOffloadPolicy, memoizeGit } from '../../../kit/hq-git-offload/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GIT-ANSWERS-KEPT-MOVED',
    title: 'origin/main moves between two questions: the second answer is for the new commit',
    async run(ctx) {
      const root = ctx.universeRoot;
      const repo = join(root, 'repo');
      const bareRemote = join(root, 'remote.git');
      const cacheDir = join(root, 'cache');
      mkdirSync(repo, { recursive: true });
      mkdirSync(cacheDir, { recursive: true });

      const g = (args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      g(['init', '-q', '-b', 'main']);
      g(['config', 'user.email', 'sim@elanous.local']);
      g(['config', 'user.name', 'sim']);
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      g(['add', '.']);
      g(['commit', '-qm', 'c1']);
      const c1 = g(['rev-parse', 'HEAD']).stdout.trim();

      writeFileSync(join(repo, 'b.txt'), 'b\n');
      g(['add', '.']);
      g(['commit', '-qm', 'c2']);
      g(['clone', '--bare', '-q', repo, bareRemote]);
      g(['remote', 'add', 'origin', bareRemote]);
      g(['fetch', '-q', 'origin']);

      const memo = memoizeGit((cwd, args) => {
        const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      }, { policy: loadHqGitOffloadPolicy(), dir: cacheDir });

      const errors: string[] = [];
      const check = (label: string, expected: unknown, observed: unknown) => {
        if (expected !== observed) errors.push(`${label}: expected ${String(expected)}, observed ${String(observed)}`);
      };

      const first = memo(repo, ['diff', '--name-only', c1, 'origin/main']);
      check('first diff status', 0, first.status);
      check('first diff stdout', 'b.txt\n', first.stdout);

      writeFileSync(join(repo, 'c.txt'), 'c\n');
      g(['add', '.']);
      g(['commit', '-qm', 'c3']);
      const c3 = g(['rev-parse', 'HEAD']).stdout.trim();
      g(['push', '-q', 'origin', 'main']);
      g(['fetch', '-q', 'origin']);

      const plainSecond = g(['diff', '--name-only', c1, c3]);
      const second = memo(repo, ['diff', '--name-only', c1, 'origin/main']);
      check('second diff status', plainSecond.status, second.status);
      check('second diff stdout', plainSecond.stdout, second.stdout);

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: errors.length ? 0 : 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
      if (errors.length) return simWorldFailure('moved origin/main returned stale answer', errors.join('\n'));
      return { ok: true };
    },
  },
];
