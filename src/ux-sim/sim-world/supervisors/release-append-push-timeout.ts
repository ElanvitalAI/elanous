import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import type { CmdRunner } from '../../../autopilot/pr-manager.js';
import { runPrLand } from '../../../cli/pr-cli.js';
import { Command } from 'commander';
import { cutReleaseBranch } from '../../../../scripts/release-loop/cut-branch.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { registerReleaseCommands } from '../../../cli/release-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const policy = parse(readFileSync(new URL('./release-append-push-timeout.policy.yaml', import.meta.url), 'utf8')) as {
  branch: string; collidingBranch: string; legacyPushTimeoutMs: number; upToDatePushMs: number;
  releasePushMs: number; testTimeoutMs: number; repositoryUrl: string; prUrl: string; version: string;
};

async function runRepair(ctx: SimWorldScenarioContext) {
  let repo = join(ctx.universeRoot, 'seed');
  const remote = join(ctx.universeRoot, 'origin.git');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr || String(result.error));
    return result.stdout.trim();
  };
  git('init', '--bare', remote);
  git('init', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.hooksPath', join(repo, 'no-hooks'));
  git('remote', 'add', 'origin', remote);
  git('-C', remote, 'config', 'uploadpack.allowFilter', 'true');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ version: policy.version }));
  git('add', 'package.json');
  git('commit', '-m', 'release base');
  const base = git('rev-parse', 'HEAD');
  const releaseRef = `refs/heads/release/${policy.version}`;
  git('push', 'origin', 'HEAD:refs/heads/main');
  git('commit', '--allow-empty', '-m', 'published cut');
  const cut = git('rev-parse', 'HEAD');
  git('push', 'origin', `HEAD:${releaseRef}`);
  git('switch', '--detach', base);
  git('switch', '-c', policy.branch);
  writeFileSync(join(repo, 'repair.txt'), 'fixed\n');
  git('add', 'repair.txt');
  git('commit', '-m', 'repair');
  const repair = git('rev-parse', 'HEAD');
  const ref = `refs/heads/${policy.branch}`;
  git('push', 'origin', `HEAD:${ref}`);
  const checkout = join(ctx.universeRoot, 'repair');
  git('clone', '--filter=blob:none', '--no-checkout', '--single-branch', '--branch', policy.branch,
    pathToFileURL(remote).href, checkout);
  repo = checkout;
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.hooksPath', join(repo, 'no-hooks'));
  git('config', '--add', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
  git('fetch', 'origin', 'main');
  git('branch', 'main', 'origin/main');
  // Pack the case variant before resolving the checked-out ref on a case-insensitive filesystem.
  git('pack-refs', '--all');
  git('branch', policy.collidingBranch, base);
  git('pack-refs', '--all');
  git('checkout', '--force', policy.branch);
  const heads = git('for-each-ref', '--format=%(refname)', 'refs/heads').split('\n');
  if (!heads.includes(ref) || !heads.includes(`refs/heads/${policy.collidingBranch}`)) {
    throw new Error('case-colliding fixture refs are missing');
  }

  // Prove the release path rejects the topic SHA while it exists only on the PR branch.
  try {
    cutReleaseBranch({ version: policy.version, base, pick: [repair], append: true, repoRoot: repo, dryRun: true });
    throw new Error('off-main repair was accepted');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('is not an ancestor of origin/main')) throw error;
  }

  let mergedRepair: string | undefined;
  let landBudget: number | undefined;
  const lines: string[] = [];
  const runCommand: CmdRunner = (cmd, args, opts) => {
    const op = args[0] === '-C' ? args.slice(2) : args;
    if (cmd === 'git') {
      if (op[0] === 'push') {
        landBudget = opts?.timeoutMs;
        if (op.at(-1) === policy.branch) {
          return { ok: false, out: '', err: `fatal: ${policy.branch} cannot be resolved to branch` };
        }
        if ((opts?.timeoutMs ?? policy.legacyPushTimeoutMs) <= policy.upToDatePushMs) {
          return { ok: false, out: '', err: 'ETIMEDOUT: command exceeded its time limit' };
        }
        if (op.at(-1)?.split(':').at(-1) !== ref) return { ok: false, out: '', err: 'wrong destination' };
      }
      if (op[0] === 'remote' && op[1] === 'get-url') return { ok: true, out: policy.repositoryUrl };
      if (op[0] === 'config' && op.includes('remote.origin.url')) return { ok: true, out: policy.repositoryUrl };
      const result = spawnSync('git', [...op], { cwd: repo, encoding: 'utf8' });
      return { ok: result.status === 0, out: result.stdout ?? '', err: result.stderr ?? '' };
    }
    if (cmd === 'gh') {
      if (op[0] === 'pr' && op[1] === 'list') return { ok: true, out: op.includes('--jq') ? '' : '[]' };
      if (op[0] === 'pr' && op[1] === 'create') return { ok: true, out: policy.prUrl };
      if (op[0] === 'pr' && op[1] === 'merge') {
        const head = git('-C', remote, 'rev-parse', ref);
        if (head !== repair) return { ok: false, out: '', err: 'repair head missing' };
        if (!op.includes('--squash')) return { ok: false, out: '', err: 'expected squash merge' };
        const tree = git('rev-parse', `${head}^{tree}`);
        mergedRepair = git('commit-tree', tree, '-p', base, '-m', 'squash repair onto main');
        git('push', 'origin', `${mergedRepair}:refs/heads/main`);
      }
      if (op[0] === 'pr' && op[1] === 'view' && op.includes('isDraft')) return { ok: true, out: 'false' };
      if (op[0] === 'pr' && op[1] === 'view' && op.some(arg => arg.includes('mergeCommit'))) {
        return { ok: true, out: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: mergedRepair } }) };
      }
    }
    return { ok: true, out: '' };
  };
  const pass = () => true;
  const code = await runPrLand({ cwd: repo, base: 'main', body: 'Repair the active release.' }, {
    run: runCommand,
    prodFreezeRoot: ctx.universeRoot,
    listUnfinishedRuns: () => [],
    queryRunningRuns: () => { throw new Error('unavailable in the synthetic universe'); },
    listOpenPrs: () => [],
    runTypecheckGate: pass, runIsolationGate: pass, runMockModuleRestoreGate: pass, runModelHardcodeGate: pass,
    runDaemonPortGate: pass, runPublicLeakGate: () => 0, runExportLeakCheck: () => ({ measured: true, hits: [] }),
    runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
    runTestInterferenceGate: async () => 0, runLandGlobalChecks: pass, runAndroidGate: pass, runPwaGate: pass, runIosGate: pass,
    out: { log: line => lines.push(line), error: line => lines.push(line) },
  });
  if (code !== 0 || !mergedRepair || landBudget === undefined) {
    return { ok: false as const, reason: 'pr land did not complete the measured push and merge', diff: lines.at(-1) ?? '' };
  }
  const cli = new Command();
  let appendBudget: number | undefined;
  registerReleaseCommands(cli, {}, {}, {}, {}, {}, {
    cutBranch: opts => cutReleaseBranch(opts, (cwd, args, spawnOptions) => {
      appendBudget = spawnOptions?.timeout;
      if (appendBudget === undefined || appendBudget <= policy.releasePushMs) {
        return { status: null, stdout: '', stderr: '', errorCode: 'ETIMEDOUT' };
      }
      return runGitCommand(cwd, args, spawnOptions);
    }),
  });
  const savedExitCode = process.exitCode;
  try {
    process.exitCode = 0;
    await cli.parseAsync(['release', 'cut-branch', '--repo-root', repo, '--version', policy.version,
      '--pick', mergedRepair, '--append'], { from: 'user' });
    if (process.exitCode) return { ok: false as const, reason: 'release cut-branch --append failed', diff: String(process.exitCode) };
  } finally {
    process.exitCode = savedExitCode ?? 0;
  }
  const tip = git('-C', remote, 'rev-parse', releaseRef);
  if (appendBudget === undefined || git('rev-parse', `${tip}^1`) !== cut || git('show', `${tip}:repair.txt`) !== 'fixed'
    || git('-C', remote, 'rev-parse', 'refs/heads/main') !== mergedRepair) {
    return { ok: false as const, reason: 'append did not publish the main repair', diff: tip };
  }
  ctx.recorder.event('release-append-push-timeout', { repair, mergedRepair, tip, landBudget, appendBudget });
  return { ok: true as const };
}

async function run(ctx: SimWorldScenarioContext) {
  const previous = process.env.ELANOUS_TRACK;
  try {
    process.env.ELANOUS_TRACK = policy.branch.split('/')[0];
    return await runRepair(ctx);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_TRACK;
    else process.env.ELANOUS_TRACK = previous;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RELEASE-APPEND-WHEN-PUSH-TIMEOUT', title: 'Land the repair before appending it to the cut', run },
];
