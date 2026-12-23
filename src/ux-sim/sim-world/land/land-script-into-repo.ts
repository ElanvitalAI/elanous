// LAND-SCRIPT-INTO-REPO — In-lock revalidation on real git fixtures: main moved on PR files -> rc 76, unrelated -> merge, head changed -> refused.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import {
  defaultDirectLandGit,
  directLandMergeExit,
  executeDirectLandGitFirst,
  landReguardMax,
} from '../../../land-guard/direct-land-git.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setupGitFixture(baseDir: string, pr: number, prFile: string): {
  remote: string;
  work: string;
  repo: string;
  guardMain: string;
  headSha: string;
} {
  const remote = join(baseDir, 'remote.git');
  const work = join(baseDir, 'work');
  const repo = join(baseDir, 'repo');
  mkdirSync(remote, { recursive: true });
  git(remote, ['init', '--bare', '-b', 'main']);

  git(baseDir, ['clone', remote, work]);
  git(work, ['config', 'user.email', 'sim@elanous.local']);
  git(work, ['config', 'user.name', 'Sim User']);
  writeFileSync(join(work, 'README.md'), 'init\n');
  git(work, ['add', 'README.md']);
  git(work, ['commit', '-q', '-m', 'init']);
  git(work, ['push', '-q', '-u', 'origin', 'main']);
  const guardMain = git(work, ['rev-parse', 'HEAD']);

  git(work, ['checkout', '-q', '-b', `feat/pr-${pr}`, 'origin/main']);
  mkdirSync(join(work, 'src'), { recursive: true });
  writeFileSync(join(work, prFile), `export const pr = ${pr};\n`);
  git(work, ['add', prFile]);
  git(work, ['commit', '-q', '-m', `feat: pr ${pr}`]);
  const headSha = git(work, ['rev-parse', 'HEAD']);
  git(work, ['push', '-q', 'origin', `HEAD:refs/heads/feat/pr-${pr}`, `HEAD:refs/pull/${pr}/head`]);

  git(baseDir, ['clone', remote, repo]);
  git(repo, ['fetch', '-q', 'origin', 'main']);
  return { remote, work, repo, guardMain, headSha };
}

function advanceMainInFixture(work: string, file: string, content: string): string {
  git(work, ['checkout', '-q', 'main']);
  mkdirSync(join(work, 'src'), { recursive: true });
  writeFileSync(join(work, file), content);
  git(work, ['add', file]);
  git(work, ['commit', '-q', '-m', `main: touch ${file}`]);
  git(work, ['push', '-q', 'origin', 'main']);
  return git(work, ['rev-parse', 'HEAD']);
}

function advancePrHeadInFixture(work: string, pr: number, file: string): string {
  git(work, ['checkout', '-q', `feat/pr-${pr}`]);
  writeFileSync(join(work, file), `export const pr = ${pr}; // updated\n`);
  git(work, ['add', file]);
  git(work, ['commit', '-q', '-m', `update pr ${pr}`]);
  const newHead = git(work, ['rev-parse', 'HEAD']);
  git(work, ['push', '-q', '--force', 'origin', `HEAD:refs/heads/feat/pr-${pr}`, `HEAD:refs/pull/${pr}/head`]);
  return newHead;
}

function holderDeps(dir: string): HqDeps {
  const leasePath = join(dir, 'lease.json');
  writeFileSync(leasePath, JSON.stringify({ holder: 'sim-hq', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }));
  return {
    config: { hostName: 'sim-hq', standby: '' },
    hostPath: join(dir, 'host'),
    localPath: join(dir, 'local.json'),
    store: fileLeaseStore(leasePath, () => 200),
    now: () => 200,
    log: () => {},
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-SCRIPT-INTO-REPO',
    title: 'In-lock revalidation on real git fixtures: main moved on PR files -> rc 76, unrelated -> merge, head changed -> refused',
    async run(ctx) {
      const seedRoot = join(ctx.universeRoot, `seed-${ctx.seed}`);
      rmSync(seedRoot, { recursive: true, force: true });
      mkdirSync(seedRoot, { recursive: true });

      const maxReguard = landReguardMax();
      const prBase = 48000 + ctx.seed * 10;

      // 1) Main moves on the PR's own file after guard -> rc 76 (reguard), 0 gh writes
      const dir1 = join(seedRoot, 'main-moved-own');
      mkdirSync(dir1, { recursive: true });
      const pr1 = prBase + 1;
      const ownFile = `src/own-${ctx.seed}.ts`;
      const fx1 = setupGitFixture(dir1, pr1, ownFile);
      advanceMainInFixture(fx1.work, ownFile, `// main touched ${ownFile}\n`);
      const ghCalls1: string[] = [];
      const res1 = executeDirectLandGitFirst({
        repo: fx1.repo,
        pr: pr1,
        expectedHead: fx1.headSha,
        guardMain: fx1.guardMain,
        visit: 1,
        reguardMax: maxReguard,
        snapshotRow: null,
        git: defaultDirectLandGit,
        gh: (_repo, args) => {
          ghCalls1.push(args.join(' '));
          return { ok: true, status: 0, stdout: '', stderr: '' };
        },
        hqDeps: holderDeps(dir1),
      });
      const rc1 = directLandMergeExit(res1);
      ctx.recorder.event('land:recheck-main-moved-own', { pr: pr1, outcome: res1.outcome, rc: rc1, ghCalls: ghCalls1.length });
      if (res1.ok || res1.outcome !== 'reguard' || rc1 !== 76 || ghCalls1.length !== 0) {
        return simWorldFailure('main-moved-own', `expected reguard/rc=76/gh=0, got outcome=${res1.outcome} rc=${rc1} gh=${ghCalls1.length} reason=${res1.ok ? 'ok' : res1.reason}`);
      }

      // 2) Main moves only on an unrelated file -> merge proceeds (rc 0, 1 gh write)
      const dir2 = join(seedRoot, 'main-moved-unrelated');
      mkdirSync(dir2, { recursive: true });
      const pr2 = prBase + 2;
      const fx2 = setupGitFixture(dir2, pr2, `src/own-${ctx.seed}.ts`);
      advanceMainInFixture(fx2.work, `src/unrelated-${ctx.seed}.ts`, `// unrelated\n`);
      const ghCalls2: string[] = [];
      const res2 = executeDirectLandGitFirst({
        repo: fx2.repo,
        pr: pr2,
        expectedHead: fx2.headSha,
        guardMain: fx2.guardMain,
        visit: 1,
        reguardMax: maxReguard,
        snapshotRow: null,
        git: defaultDirectLandGit,
        gh: (_repo, args) => {
          ghCalls2.push(args.join(' '));
          return { ok: true, status: 0, stdout: 'merged\n', stderr: '' };
        },
        hqDeps: holderDeps(dir2),
      });
      const rc2 = directLandMergeExit(res2);
      ctx.recorder.event('land:recheck-main-moved-unrelated', { pr: pr2, outcome: res2.outcome, rc: rc2, ghCalls: ghCalls2.length });
      if (!res2.ok || res2.outcome !== 'landed' || rc2 !== 0 || ghCalls2.length !== 1) {
        return simWorldFailure('main-moved-unrelated', `expected landed/rc=0/gh=1, got outcome=${res2.outcome} rc=${rc2} gh=${ghCalls2.length}`);
      }

      // 3) PR head changes after guard -> merge refused (rc 7, 0 gh writes)
      const dir3 = join(seedRoot, 'head-changed');
      mkdirSync(dir3, { recursive: true });
      const pr3 = prBase + 3;
      const ownFile3 = `src/head-${ctx.seed}.ts`;
      const fx3 = setupGitFixture(dir3, pr3, ownFile3);
      advancePrHeadInFixture(fx3.work, pr3, ownFile3);
      const ghCalls3: string[] = [];
      const res3 = executeDirectLandGitFirst({
        repo: fx3.repo,
        pr: pr3,
        expectedHead: fx3.headSha,
        guardMain: fx3.guardMain,
        visit: 1,
        reguardMax: maxReguard,
        snapshotRow: null,
        git: defaultDirectLandGit,
        gh: (_repo, args) => {
          ghCalls3.push(args.join(' '));
          return { ok: true, status: 0, stdout: '', stderr: '' };
        },
        hqDeps: holderDeps(dir3),
      });
      const rc3 = directLandMergeExit(res3);
      ctx.recorder.event('land:recheck-head-changed', { pr: pr3, outcome: res3.outcome, rc: rc3, ghCalls: ghCalls3.length });
      if (res3.ok || res3.outcome !== 'refused' || rc3 !== 7 || ghCalls3.length !== 0) {
        return simWorldFailure('head-changed', `expected refused/rc=7/gh=0, got outcome=${res3.outcome} rc=${rc3} gh=${ghCalls3.length} reason=${res3.ok ? 'ok' : res3.reason}`);
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
      return { ok: true };
    },
  },
];
