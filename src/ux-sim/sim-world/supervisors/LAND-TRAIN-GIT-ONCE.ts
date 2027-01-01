import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { handGreenGit } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-TRAIN-GIT-ONCE',
    title: 'Repeated train git checks of the same commit reuse the first answer without another git call, while a changed HEAD asks again',
    async run(ctx) {
      const root = ctx.universeRoot;
      const repo = join(root, 'repo');
      const cacheDir = join(root, 'git-read-cache');
      const binDir = join(root, 'bin');
      const logFile = join(root, 'git.log');
      mkdirSync(repo, { recursive: true });
      mkdirSync(cacheDir, { recursive: true });
      mkdirSync(binDir, { recursive: true });

      const realGit = Bun.which('git');
      if (!realGit) return simWorldFailure('git binary not found', 'git missing');

      const rawGit = (args: string[]): string => {
        const r = spawnSync(realGit, ['-C', repo, ...args], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
        return r.stdout.trim();
      };

      rawGit(['init', '-q', '-b', 'main']);
      rawGit(['config', 'user.email', 'sim@elanous.local']);
      rawGit(['config', 'user.name', 'sim']);

      const commitFile = (rel: string, content: string, msg: string): string => {
        const full = join(repo, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
        rawGit(['add', rel]);
        rawGit(['commit', '-qm', msg]);
        return rawGit(['rev-parse', 'HEAD']);
      };

      const mainSha = commitFile('README.md', 'base\n', 'base');
      rawGit(['checkout', '-qb', 'pr-1', mainSha]);
      const head1 = commitFile('src/first.ts', 'export const first = 1;\n', 'first change');
      const head2 = commitFile('src/second.ts', 'export const second = 2;\n', 'second change');

      // Spy wrapper on PATH so every spawnSync('git', ...) from handGreenGit is counted.
      const gitWrapper = join(binDir, 'git');
      writeFileSync(
        gitWrapper,
        `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(logFile)}\nexec ${JSON.stringify(realGit)} "$@"\n`,
      );
      chmodSync(gitWrapper, 0o755);

      const readCalls = (): string[] => {
        try {
          return readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
        } catch {
          return [];
        }
      };
      const resetLog = (): void => writeFileSync(logFile, '');

      const prevPath = process.env.PATH;
      const prevCacheDir = process.env.ELANOUS_GIT_READ_CACHE_DIR;
      process.env.PATH = `${binDir}:${prevPath ?? ''}`;
      process.env.ELANOUS_GIT_READ_CACHE_DIR = cacheDir;

      try {
        const git = handGreenGit(repo);
        const query = (head: string) => ['diff', '--name-only', '-z', '--no-renames', `${mainSha}...${head}`];

        // 1. First check of head1 must invoke git and return src/first.ts.
        resetLog();
        const r1 = git(query(head1));
        const firstCalls = readCalls().length;
        const files1 = r1.stdout.split('\0').filter(Boolean);
        if (r1.status !== 0 || files1.join(',') !== 'src/first.ts' || firstCalls < 1) {
          return simWorldFailure(
            `first check head1 status=${r1.status} files=${files1.join(',')} calls=${firstCalls}`,
            'First check of commit must invoke git and return its changed file',
          );
        }

        // 2. C1 / U1: Second check of the same commit head1 must reuse the first answer with 0 git calls.
        resetLog();
        const r2 = git(query(head1));
        const secondCalls = readCalls().length;
        if (r2.status !== 0 || r2.stdout !== r1.stdout || secondCalls !== 0) {
          return simWorldFailure(
            `repeat check head1 status=${r2.status} sameOut=${r2.stdout === r1.stdout} calls=${secondCalls}`,
            'Second check of the same commit must reuse the first answer without calling git',
          );
        }

        // 3. E1: Changed HEAD (head2) must ask git again and return the updated diff.
        resetLog();
        const r3 = git(query(head2));
        const changedHeadCalls = readCalls().length;
        const files2 = r3.stdout.split('\0').filter(Boolean);
        if (r3.status !== 0 || files2.join(',') !== 'src/first.ts,src/second.ts' || changedHeadCalls < 1) {
          return simWorldFailure(
            `changed head2 status=${r3.status} files=${files2.join(',')} calls=${changedHeadCalls}`,
            'Changed HEAD must ask git again and return the new diff',
          );
        }

        // 4. Repeat check of head2 must also reuse without calling git.
        resetLog();
        const r4 = git(query(head2));
        const secondHeadRepeatCalls = readCalls().length;
        if (r4.status !== 0 || r4.stdout !== r3.stdout || secondHeadRepeatCalls !== 0) {
          return simWorldFailure(
            `repeat check head2 status=${r4.status} sameOut=${r4.stdout === r3.stdout} calls=${secondHeadRepeatCalls}`,
            'Second check of the new HEAD must reuse its answer without calling git',
          );
        }

        ctx.recorder.event('land-train-git-once', {
          firstCalls,
          secondCalls,
          changedHeadCalls,
          secondHeadRepeatCalls,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 4,
          completed: 4,
          hints: 0,
          calls: firstCalls + changedHeadCalls,
          costUsd: 0,
          timeMs: 1,
        });

        return { ok: true };
      } finally {
        if (prevPath === undefined) delete process.env.PATH;
        else process.env.PATH = prevPath;
        if (prevCacheDir === undefined) delete process.env.ELANOUS_GIT_READ_CACHE_DIR;
        else process.env.ELANOUS_GIT_READ_CACHE_DIR = prevCacheDir;
      }
    },
  },
];
