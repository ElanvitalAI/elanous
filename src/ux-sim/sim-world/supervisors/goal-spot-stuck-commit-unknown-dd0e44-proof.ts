// Proof-only: production fix FIRST-WORK-ANY-HEAD landed in #54613 (83ac66f40c) in src/res-graphs/machine-prepare.ts.
// GOAL-SPOT-STUCK-COMMIT-UNKNOWN-DD0E44-PROOF — Both gcp/elanous-hq-golden machines pass spot-ready commit when bare HEAD is unborn.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRealWork, prepareMachine } from '../../../res-graphs/machine-prepare.js';
import type { ReadyExit, ReadyResult } from '../../../kit/spot-ready/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string | undefined, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
};

const commitCount = (bareDir: string) =>
  git(undefined, '--git-dir=' + bareDir, 'cat-file', '--batch-check', '--batch-all-objects')
    .split('\n')
    .filter(l => l.includes(' commit ')).length;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SPOT-STUCK-COMMIT-UNKNOWN-DD0E44-PROOF',
    title: 'A new gcp/elanous-hq-golden machine passes spot-ready commit when bare HEAD is unborn',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'state');
      const hq = join(ctx.universeRoot, 'hq.git');
      mkdirSync(root, { recursive: true });

      // Seed HQ bare repo with one initial commit on main.
      const seedWork = mkdtempSync(join(ctx.universeRoot, 'seed-'));
      git(seedWork, 'init', '-q', '-b', 'main');
      writeFileSync(join(seedWork, 'README.md'), 'hq\n');
      git(seedWork, 'add', 'README.md');
      git(seedWork, 'commit', '-qm', 'init');
      const baseSha = git(seedWork, 'rev-parse', 'HEAD');
      git(undefined, 'clone', '-q', '--bare', seedWork, hq);

      const hosts = ['spot-gcp-12241214-b4512ab7', 'spot-gcp-12241305-8b7fe217'] as const;
      const results: Array<{ host: string; exit: ReadyExit; roles: string[]; gaveUp: ReadyResult['gaveUp'] }> = [];
      let expectedHqCommits = commitCount(hq);

      for (const host of hosts) {
        const home = join(ctx.universeRoot, `home-${host}`);
        const repo = join(home, 'elanous-hq', 'repo.git');
        mkdirSync(join(home, 'elanous-hq'), { recursive: true });
        // Replicate golden-build-guest.sh: bare init with default unborn HEAD (master) + refs/heads/main fetched.
        git(undefined, 'init', '-q', '--bare', '-b', 'master', repo);
        git(undefined, '--git-dir=' + repo, 'fetch', '-q', hq, 'refs/heads/main:refs/heads/main');
        git(undefined, '--git-dir=' + repo, 'config', 'user.name', host);
        git(undefined, '--git-dir=' + repo, 'config', 'user.email', `${host}@localhost`);

        const work = liveRealWork({
          hqRepo: () => hq,
          repoDir: '$HOME/elanous-hq/repo.git',
          brain: () => null,
          timeoutMs: 20_000,
          ssh: async (_, script) => {
            const r = spawnSync('bash', ['-s'], {
              input: script,
              encoding: 'utf8',
              env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
            });
            return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
          },
        });

        const end = await prepareMachine(
          root,
          { host, kind: 'spot', roles: ['gate', 'test', 'hand'] },
          {
            now: () => Date.now(),
            steps: {
              detect: async () => null,
              source: async () => null,
              versions: async () => null,
              logins: async () => null,
              check: async () => null,
              think: async () => null,
              commit: async () => work.commit(host),
              store: async () => null,
              register: async () => null,
            },
            record: () => {},
          },
        );
        results.push({ host, exit: end.exit, roles: end.roles, gaveUp: end.gaveUp });
        expectedHqCommits += 1;

        if (end.exit !== 'ready') {
          return simWorldFailure(
            `${host} did not become ready: exit=${end.exit} gaveUp=${JSON.stringify(end.gaveUp)}`,
            `${host}: ${end.why}`,
          );
        }
        if (!end.roles.includes('hand') || end.gaveUp.length > 0) {
          return simWorldFailure(
            `${host} lost hand role at commit: ${JSON.stringify(end)}`,
            `${host}: ${JSON.stringify(end.gaveUp)}`,
          );
        }
        if (commitCount(hq) !== expectedHqCommits) {
          return simWorldFailure(
            `HQ did not receive commit from ${host}: got ${commitCount(hq)} expected ${expectedHqCommits}`,
            `base=${baseSha}`,
          );
        }
        const leftoverRefs = git(undefined, '--git-dir=' + repo, 'for-each-ref', 'refs/elanous');
        if (leftoverRefs !== '') {
          return simWorldFailure(`${host} left refs/elanous behind: ${leftoverRefs}`, leftoverRefs);
        }
      }

      // Negative edge: a bare repo with unborn HEAD and no commits at all must fail closed, never pass.
      const emptyHome = join(ctx.universeRoot, 'home-empty');
      const emptyRepo = join(emptyHome, 'elanous-hq', 'repo.git');
      mkdirSync(join(emptyHome, 'elanous-hq'), { recursive: true });
      git(undefined, 'init', '-q', '--bare', '-b', 'nobody', emptyRepo);
      const emptyWork = liveRealWork({
        hqRepo: () => hq,
        repoDir: '$HOME/elanous-hq/repo.git',
        brain: () => null,
        timeoutMs: 20_000,
        ssh: async (_, script) => {
          const r = spawnSync('bash', ['-s'], {
            input: script,
            encoding: 'utf8',
            env: { ...process.env, HOME: emptyHome, GIT_CONFIG_NOSYSTEM: '1' },
          });
          return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
        },
      });
      const emptyEnd = await prepareMachine(
        root,
        { host: 'spot-gcp-empty', kind: 'spot', roles: ['gate', 'test', 'hand'] },
        {
          now: () => Date.now(),
          steps: {
            detect: async () => null,
            source: async () => null,
            versions: async () => null,
            logins: async () => null,
            check: async () => null,
            think: async () => null,
            commit: async () => emptyWork.commit('spot-gcp-empty'),
            store: async () => null,
            register: async () => null,
          },
          record: () => {},
        },
      );
      if (emptyEnd.exit !== 'limited' || emptyEnd.roles.includes('hand') || emptyEnd.gaveUp[0]?.step !== 'commit') {
        return simWorldFailure(
          `empty repo did not fail closed at commit: ${JSON.stringify(emptyEnd)}`,
          JSON.stringify(emptyEnd),
        );
      }

      ctx.recorder.event('spot.commit.unborn-head', { results, emptyExit: emptyEnd.exit });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, timeMs: 0 });
      return { ok: true };
    },
  },
];
