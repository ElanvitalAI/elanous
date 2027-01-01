import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadHqGitOffloadPolicy, memoizeGit } from '../../../kit/hq-git-offload/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GIT-ANSWERS-KEPT',
    title: 'A question about fixed commits is asked of git once on a host, not once per process',
    async run(ctx) {
      const root = ctx.universeRoot;
      const repo = join(root, 'repo');
      const cacheDir = join(root, 'cache');
      mkdirSync(repo, { recursive: true });
      mkdirSync(cacheDir, { recursive: true });

      const g = (args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      g(['init', '-q', '-b', 'main']);
      g(['config', 'user.email', 'sim@elanous.local']);
      g(['config', 'user.name', 'sim']);

      const shas: string[] = [];
      for (let i = 0; i < 20; i++) {
        writeFileSync(join(repo, `f${i}.txt`), `line-${i}\n`);
        g(['add', '.']);
        g(['commit', '-qm', `c${i}\n\nCo-Authored-By: Dev${i} <d${i}@e>`]);
        shas.push(g(['rev-parse', 'HEAD']).stdout.trim());
      }
      g(['repack', '-adq']);

      const errors: string[] = [];
      const check = (id: string, label: string, expected: unknown, observed: unknown) => {
        if (expected !== observed) errors.push(`${id} ${label}: expected ${String(expected)}, observed ${String(observed)}`);
      };

      // Build 100 fixed-commit questions across all 6 supported shapes
      const baseShapes: string[][] = [];
      for (let i = 1; i < shas.length; i++) {
        const prev = shas[i - 1]!;
        const cur = shas[i]!;
        baseShapes.push(['rev-parse', `${cur}^{commit}`, `${prev}^{commit}`]);
        baseShapes.push(['rev-parse', `${cur}^`]);
        baseShapes.push(['diff-tree', '-r', '--no-commit-id', '--name-only', `${cur}^`, cur]);
        baseShapes.push(['merge-base', prev, cur]);
        baseShapes.push(['rev-list', '--no-merges', cur, `^${shas[0]!}`]);
      }
      baseShapes.push(['log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${shas[0]!}..${shas[shas.length - 1]!}`]);
      const q100: string[][] = [];
      while (q100.length < 100) q100.push(baseShapes[q100.length % baseShapes.length]!);

      // 1. Verify answers equal plain git on every supported shape
      const policy = loadHqGitOffloadPolicy();
      check('C1', 'policy loaded', true, policy !== null);
      const memo = memoizeGit((cwd, args) => {
        const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      }, { policy, dir: cacheDir });

      const sample6: string[][] = [
        ['rev-parse', `${shas[2]!}^{commit}`, `${shas[1]!}^{commit}`],
        ['rev-parse', `${shas[2]!}^`],
        ['diff-tree', '-r', '--no-commit-id', '--name-only', `${shas[2]!}^`, shas[2]!],
        ['merge-base', shas[1]!, shas[2]!],
        ['rev-list', '--no-merges', shas[2]!, `^${shas[0]!}`],
        ['log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${shas[0]!}..${shas[2]!}`],
      ];
      for (const q of sample6) {
        const plain = g(q);
        const got = memo(repo, q);
        check('SHAPES', `${q[0]} status`, plain.status, got.status);
        check('SHAPES', `${q[0]} stdout`, plain.stdout, got.stdout);
      }

      // 2. Cross-process: Process 1 warms all 100 questions; Process 2 repeats them with a failing git shim on PATH
      const offloadMod = resolve(import.meta.dir, '../../../kit/hq-git-offload/index.js');
      const childScript = `
        import { spawnSync } from 'node:child_process';
        import { loadHqGitOffloadPolicy, memoizeGit } from ${JSON.stringify(offloadMod)};
        let spawns = 0;
        const memo = memoizeGit((cwd, args) => {
          spawns++;
          const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        }, { policy: loadHqGitOffloadPolicy(), dir: ${JSON.stringify(cacheDir)} });
        const qs = ${JSON.stringify(q100)};
        const res = qs.map((q) => memo(${JSON.stringify(repo)}, q));
        console.log(JSON.stringify({ spawns, ok: res.every((r) => r.status === 0), res }));
      `;

      const p1 = spawnSync(process.execPath, ['-e', childScript], { encoding: 'utf8' });
      check('C1', 'process 1 exit 0', 0, p1.status);
      const r1 = p1.status === 0 ? JSON.parse(p1.stdout.trim()) as { spawns: number; ok: boolean } : { spawns: -1, ok: false };
      check('C1', 'process 1 ok', true, r1.ok);

      const fakeBin = join(root, 'fake-bin');
      mkdirSync(fakeBin, { recursive: true });
      const gitShim = join(fakeBin, 'git');
      const shimLog = join(root, 'git-shim.log');
      writeFileSync(shimLog, '');
      writeFileSync(gitShim, '#!/bin/sh\necho "UNEXPECTED_GIT_SPAWN" >> "$GIT_SHIM_LOG"\necho "UNEXPECTED_GIT_SPAWN" >&2\nexit 99\n');
      spawnSync('chmod', ['+x', gitShim]);

      const p2 = spawnSync(process.execPath, ['-e', childScript], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, GIT_SHIM_LOG: shimLog },
      });
      check('C1', 'process 2 exit 0', 0, p2.status);
      const r2 = p2.status === 0 ? JSON.parse(p2.stdout.trim()) as { spawns: number; ok: boolean } : { spawns: -1, ok: false };
      check('C1', 'process 2 ok', true, r2.ok);
      check('C1', 'process 2 git starts', 0, r2.spawns);
      check('C1', 'process 2 stderr', '', p2.stderr);
      check('C1', 'process 2 shim log', '', readFileSync(shimLog, 'utf8'));
      const replies = p2.status === 0 ? (r2 as typeof r2 & { res: Array<{ status: number | null; stdout: string; stderr: string }> }).res : [];
      check('C1', 'process 2 reply count', q100.length, replies.length);
      for (const [i, q] of q100.entries()) {
        const plain = g(q);
        const got = replies[i];
        check('C1', `question ${i} status`, plain.status, got?.status);
        check('C1', `question ${i} stdout`, plain.stdout, got?.stdout);
        check('C1', `question ${i} stderr`, plain.stderr, got?.stderr);
      }

      // 3. E1: Removed commit (pack removed) fails exactly like plain git
      g(['checkout', '-qb', 'prune-branch', shas[0]!]);
      writeFileSync(join(repo, 'prune.txt'), 'prune\n');
      g(['add', '.']);
      g(['commit', '-qm', 'prune me']);
      const pruneSha = g(['rev-parse', 'HEAD']).stdout.trim();
      g(['checkout', '-q', 'main']);
      g(['repack', '-adq']);

      const pruneScript = `
        import { spawnSync } from 'node:child_process';
        import { loadHqGitOffloadPolicy, memoizeGit } from ${JSON.stringify(offloadMod)};
        const memo = memoizeGit((cwd, args) => {
          const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        }, { policy: loadHqGitOffloadPolicy(), dir: ${JSON.stringify(cacheDir)} });
        const r = memo(${JSON.stringify(repo)}, ['rev-parse', ${JSON.stringify(`${pruneSha}^{commit}`)}]);
        console.log(JSON.stringify({ status: r.status, stderr: r.stderr }));
      `;
      const pw1 = spawnSync(process.execPath, ['-e', pruneScript], { encoding: 'utf8' });
      check('E1', 'warm pruned sha exit 0', 0, pw1.status);
      const rw1 = pw1.status === 0 ? JSON.parse(pw1.stdout.trim()) as { status: number } : { status: -1 };
      check('E1', 'warm pruned sha ok', 0, rw1.status);

      g(['branch', '-D', 'prune-branch']);
      g(['reflog', 'expire', '--expire=now', '--all']);
      g(['repack', '-adq']);

      const plainPruned = g(['rev-parse', `${pruneSha}^{commit}`]);
      const pw2 = spawnSync(process.execPath, ['-e', pruneScript], { encoding: 'utf8' });
      const rw2 = pw2.status === 0 ? JSON.parse(pw2.stdout.trim()) as { status: number; stderr: string } : { status: -1, stderr: '' };
      check('E1', 'pruned sha status matches plain git', plainPruned.status, rw2.status);
      check('E1', 'pruned sha stderr matches plain git', plainPruned.stderr, rw2.stderr);

      // 4. E2: origin/main moves between two questions
      const bareRemote = join(root, 'remote.git');
      g(['clone', '--bare', '-q', repo, bareRemote]);
      g(['remote', 'add', 'origin', bareRemote]);
      g(['fetch', '-q', 'origin']);
      const oldDiff = memo(repo, ['diff', '--name-only', shas[0]!, 'origin/main']);
      check('E2', 'initial origin/main diff ok', 0, oldDiff.status);

      g(['checkout', '-q', 'main']);
      writeFileSync(join(repo, 'moved.txt'), 'moved\n');
      g(['add', '.']);
      g(['commit', '-qm', 'moved main']);
      const newSha = g(['rev-parse', 'HEAD']).stdout.trim();
      g(['push', '-q', 'origin', 'main']);
      g(['fetch', '-q', 'origin']);

      const plainMoved = g(['diff', '--name-only', shas[0]!, newSha]);
      const newDiff = memo(repo, ['diff', '--name-only', shas[0]!, 'origin/main']);
      check('E2', 'moved origin/main diff status', plainMoved.status, newDiff.status);
      check('E2', 'moved origin/main diff stdout', plainMoved.stdout, newDiff.stdout);

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: errors.length ? 0 : 4, hints: 0, calls: r2.spawns, costUsd: 0, timeMs: 1 });
      if (errors.length) return simWorldFailure('git-answers-kept mismatch', errors.join('\n'));
      return { ok: true };
    },
  },
];
