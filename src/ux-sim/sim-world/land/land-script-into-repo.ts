// LAND-SCRIPT-INTO-REPO — In-lock revalidation on real git fixtures: main moved on PR files -> rc 76, unrelated -> merge, head changed -> refused.
import { execFileSync, spawnSync } from 'node:child_process';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { liveShell, runOpsStep } from '../../../kit/ops-work/step.js';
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

// Invoke the same shipped merge verb used by the graph's locked merge node.
function mergeCli(fx: { repo: string; headSha: string; guardMain: string }, pr: number) {
  return spawnSync(process.execPath, [join(import.meta.dir, '../../../land-guard/direct-land-git.ts'),
    'merge', String(pr), fx.headSha, '--repo', fx.repo, '--guard-main', fx.guardMain, '--visit', '1', '--json'],
    { encoding: 'utf8', timeout: 120_000 });
}

// Run the shipped graph's actual locked merge node with the real shell and git fixture.
async function lockedMerge(fx: { repo: string; headSha: string; guardMain: string }, pr: number, dir: string) {
  const runtime = resolve(import.meta.dir, '../../../..');
  const doc = readGraphFile(join(runtime, 'graphs/ops/direct-land.yaml')) as Record<string, any>;
  // The graph's node-specific rights identify its sole privileged (merge) node.
  const privilegedNodes = Object.keys(doc.ops?.rights?.nodes ?? {});
  const node = privilegedNodes.length === 1
    ? (doc.nodes as Array<{ node_id: string; input: Record<string, unknown> }>).find(n => n.node_id === privilegedNodes[0])
    : undefined;
  if (!node) return { rc: null, outcome: 'missing-node', held: false, stdoutTail: '' };
  const stateRoot = join(dir, 'step-state');
  const seatState = join(dir, 'seat-state');
  const runDir = join(dir, 'runs');
  const lockDir = join(dir, 'locks');
  mkdirSync(seatState, { recursive: true });
  mkdirSync(join(dir, 'seats'), { recursive: true });
  symlinkSync(fx.repo, join(dir, 'seats/OP'), 'dir');
  mkdirSync(join(runDir, 'fixture', 'squash'), { recursive: true });
  writeFileSync(join(runDir, 'fixture', 'main'), fx.guardMain);
  writeFileSync(join(runDir, 'fixture', 'squash', 'subject'), 'fixture');
  writeFileSync(join(runDir, 'fixture', 'squash', 'msg'), 'fixture');
  const base = loadOpsWorkPolicy();
  const policy = { ...base, step: { ...base.step, runDir, lockDir } };
  let held = false;
  const result = await runOpsStep({ graphId: doc.graph_id, runId: 'fixture', nodeId: node.node_id, input: { pr: String(pr), head: fx.headSha }, nodeInput: node.input }, doc, {
    shell: async (body, opts) => {
      held = existsSync(join(lockDir, 'land-merge'));
      return liveShell(body, opts);
    }, policy, header: readOpsHeader(doc).header, vars: { stateRoot, seatState, runtime },
    env: { ...process.env, ELANOUS_ACTOR: 'OP' }, now: () => new Date(),
  });
  return { ...result, held };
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
      // U1: exercise the shipped merge CLI, not just its imported implementation.
      const cli1 = mergeCli(fx1, pr1);
      let cliResult1: { outcome?: string; movedFiles?: string[]; ghCalls?: number } = {};
      try { cliResult1 = JSON.parse(cli1.stdout); } catch { /* Report malformed output as a failed measurement. */ }
      if (cli1.status !== 76 || cliResult1.outcome !== 'reguard' || !cliResult1.movedFiles?.includes(ownFile) || cliResult1.ghCalls !== 0) {
        return simWorldFailure(`U1 PR-file move expected merge CLI rc=76/reguard/file=${ownFile}/gh=0, observed rc=${cli1.status}/${cliResult1.outcome ?? 'unreadable'}/files=${JSON.stringify(cliResult1.movedFiles)}/gh=${cliResult1.ghCalls}; ${cli1.stderr}`);
      }

      const locked1 = await lockedMerge(fx1, pr1, dir1);
      if (locked1.rc !== 76 || locked1.outcome !== 'partial' || !locked1.held) {
        return simWorldFailure(`C1 PR-file move expected locked merge rc=76/partial/held=true, observed rc=${locked1.rc}/outcome=${locked1.outcome}/held=${locked1.held}; output=${JSON.stringify(locked1.stdoutTail)}`);
      }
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
        return simWorldFailure(`C1 PR-file move expected reguard/rc=76/gh=0, observed outcome=${res1.outcome} rc=${rc1} gh=${ghCalls1.length} reason=${res1.ok ? 'ok' : res1.reason}`);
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
        return simWorldFailure(`E1 unrelated main move expected landed/rc=0/gh=1, observed outcome=${res2.outcome} rc=${rc2} gh=${ghCalls2.length}`);
      }

      // E1: the unrelated change reaches the real GitHub merge boundary, pinned to the guarded head.
      const expectedMerge = `pr merge ${pr2} --squash --match-head-commit ${fx2.headSha} `;
      if (!ghCalls2[0]?.startsWith(expectedMerge)) {
        return simWorldFailure(`E1 unrelated main move expected merge command starting ${expectedMerge}, observed ${ghCalls2[0] ?? 'no command'}`);
      }

      // 3) PR head changes after guard -> merge refused (rc 7, 0 gh writes)
      const dir3 = join(seedRoot, 'head-changed');
      mkdirSync(dir3, { recursive: true });
      const pr3 = prBase + 3;
      const ownFile3 = `src/head-${ctx.seed}.ts`;
      const fx3 = setupGitFixture(dir3, pr3, ownFile3);
      const newHead3 = advancePrHeadInFixture(fx3.work, pr3, ownFile3);
      const cli3 = mergeCli(fx3, pr3);
      let cliResult3: { outcome?: string; head?: string; ghCalls?: number; reason?: string } = {};
      try { cliResult3 = JSON.parse(cli3.stdout); } catch { /* Report malformed output as a failed measurement. */ }
      if (cli3.status !== 7 || cliResult3.outcome !== 'refused' || cliResult3.head !== newHead3 || cliResult3.ghCalls !== 0 || !cliResult3.reason?.includes(fx3.headSha) || !cliResult3.reason?.includes(newHead3)) {
        return simWorldFailure(`U1 changed head expected merge CLI rc=7/refused/heads=${fx3.headSha},${newHead3}/gh=0, observed rc=${cli3.status}/${cliResult3.outcome ?? 'unreadable'}/head=${cliResult3.head}/gh=${cliResult3.ghCalls}/reason=${cliResult3.reason}; ${cli3.stderr}`);
      }

      const locked3 = await lockedMerge(fx3, pr3, dir3);
      if (locked3.rc !== 7 || locked3.outcome !== 'fail' || !locked3.held) {
        return simWorldFailure(`C1 changed head expected locked merge rc=7/fail/held=true, observed rc=${locked3.rc}/outcome=${locked3.outcome}/held=${locked3.held}; output=${JSON.stringify(locked3.stdoutTail)}`);
      }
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
        return simWorldFailure(`C1 changed head expected refused/rc=7/gh=0, observed outcome=${res3.outcome} rc=${rc3} gh=${ghCalls3.length} reason=${res3.ok ? 'ok' : res3.reason}`);
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
      return { ok: true };
    },
  },
];
