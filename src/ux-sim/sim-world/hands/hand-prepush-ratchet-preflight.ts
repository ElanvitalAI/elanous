// HAND-PREPUSH-RATCHET-PREFLIGHT — Hand push path runs ratchet-preflight on working tree and blocks push on hardcoded host, model, or resource literals
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCli } from '../../../git-fs/git-cli.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';

interface CliResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function invokeRunGitCli(cwd: string, home: string, args: string[]): CliResult {
  const savedCwd = process.cwd();
  const savedExitCode = process.exitCode;
  const savedHome = process.env.HOME;
  const savedXdgConfig = process.env.XDG_CONFIG_HOME;
  const savedXdgState = process.env.XDG_STATE_HOME;
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  const capture = (sink: Buffer[]) => ((chunk: string | Uint8Array, encodingOrCallback?: unknown, callback?: unknown) => {
    sink.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
    const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
    if (typeof done === 'function') (done as () => void)();
    return true;
  }) as typeof process.stdout.write;
  let status = 1;
  try {
    process.chdir(cwd);
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, '.config');
    process.env.XDG_STATE_HOME = join(home, '.local', 'state');
    process.exitCode = 0;
    process.stdout.write = capture(out);
    process.stderr.write = capture(err);
    try {
      runGitCli(args);
    } finally {
      process.stdout.write = stdoutWrite;
      process.stderr.write = stderrWrite;
    }
    status = Number(process.exitCode ?? 0);
  } finally {
    process.chdir(savedCwd);
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedXdgConfig;
    if (savedXdgState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = savedXdgState;
    process.exitCode = savedExitCode ?? 0;
  }
  return { status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') };
}

function gitIn(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function setupFakeWorktree(root: string, name: string, branch: string, files: Record<string, string>): { repo: string; remote: string; home: string; headSha: string } {
  const base = join(root, name);
  const remote = join(base, 'remote.git');
  const repo = join(base, 'repo');
  const home = join(base, 'home');
  mkdirSync(remote, { recursive: true });
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });

  gitIn(remote, ['init', '--bare', '-q', '-b', 'main']);
  gitIn(repo, ['init', '-q', '-b', 'main']);
  gitIn(repo, ['config', 'user.name', 'Sim Hand']);
  gitIn(repo, ['config', 'user.email', 'hand@example.invalid']);
  gitIn(repo, ['remote', 'add', 'origin', remote]);
  writeFileSync(join(repo, 'README.md'), 'base\n');
  gitIn(repo, ['add', 'README.md']);
  gitIn(repo, ['commit', '-q', '-m', 'base main']);
  gitIn(repo, ['push', '-q', 'origin', 'main']);

  gitIn(repo, ['checkout', '-q', '-b', branch]);
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(repo, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, body);
  }
  gitIn(repo, ['add', '-A']);
  const msg = `${name}\n\nSeat: OPC\nRuntime: eln\nModel: none\nRun: simkit\nHost: sim-host`;
  gitIn(repo, ['commit', '-q', '-m', msg]);
  const headSha = gitIn(repo, ['rev-parse', 'HEAD']).trim();
  return { repo, remote, home, headSha };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HAND-PREPUSH-RATCHET-PREFLIGHT',
    title: 'Hand push path runs ratchet-preflight on working tree and blocks push on hardcoded host, model, or resource literals',
    async run(ctx) {
      // Construct literals dynamically so SimWorld source itself stays ratchet-clean.
      // The refusal knows the machines the registry knows (#48018), and this universe has no ledger, so the names come from the registry's seed.
      const [badHostLiteral, badHostWorkingTreeLiteral] = DEFAULT_HOSTS.map(h => h.host);
      const badModelLiteral = ['claude', 'opus', '4', '6'].join('-');
      const badResourceLiteral = ['/elanous', 'hq/runs'].join('-');

      const hostTree = setupFakeWorktree(ctx.universeRoot, 'case-host', 'feat/preflight-host', {
        'src/host-target.ts': `export const host = '${badHostLiteral}';\n`,
      });
      const hostRes = invokeRunGitCli(hostTree.repo, hostTree.home, ['push', 'origin', 'refs/heads/feat/preflight-host:refs/heads/feat/preflight-host']);
      const hostRemote = gitIn(hostTree.repo, ['ls-remote', hostTree.remote, 'refs/heads/feat/preflight-host']).trim();
      const hostBlocked = hostRes.status === 1
        && hostRes.stderr.includes('push ratchet-preflight refused')
        && hostRes.stderr.includes('[host]')
        && hostRemote === '';
      ctx.recorder.event('hand-prepush.host', { status: hostRes.status, remoteEmpty: hostRemote === '', blocked: hostBlocked });

      const modelTree = setupFakeWorktree(ctx.universeRoot, 'case-model', 'feat/preflight-model', {
        'src/model-target.ts': `export const model = '${badModelLiteral}';\n`,
      });
      const modelRes = invokeRunGitCli(modelTree.repo, modelTree.home, ['push', 'origin', 'refs/heads/feat/preflight-model:refs/heads/feat/preflight-model']);
      const modelRemote = gitIn(modelTree.repo, ['ls-remote', modelTree.remote, 'refs/heads/feat/preflight-model']).trim();
      const modelBlocked = modelRes.status === 1
        && modelRes.stderr.includes('push ratchet-preflight refused')
        && modelRes.stderr.includes('[model]')
        && modelRemote === '';
      ctx.recorder.event('hand-prepush.model', { status: modelRes.status, remoteEmpty: modelRemote === '', blocked: modelBlocked });

      const resourceTree = setupFakeWorktree(ctx.universeRoot, 'case-resource', 'feat/preflight-resource', {
        'src/resource-target.ts': `export const root = '${badResourceLiteral}';\n`,
      });
      const resourceRes = invokeRunGitCli(resourceTree.repo, resourceTree.home, ['push', 'origin', 'refs/heads/feat/preflight-resource:refs/heads/feat/preflight-resource']);
      const resourceRemote = gitIn(resourceTree.repo, ['ls-remote', resourceTree.remote, 'refs/heads/feat/preflight-resource']).trim();
      const resourceBlocked = resourceRes.status === 1
        && resourceRes.stderr.includes('push ratchet-preflight refused')
        && resourceRes.stderr.includes('[resource]')
        && resourceRemote === '';
      ctx.recorder.event('hand-prepush.resource', { status: resourceRes.status, remoteEmpty: resourceRemote === '', blocked: resourceBlocked });

      const dirtyTree = setupFakeWorktree(ctx.universeRoot, 'case-dirty-then-clean', 'feat/preflight-clean', {
        'src/clean-target.ts': "export const source = 'catalog';\n",
      });
      const dirtyFile = join(dirtyTree.repo, 'src/uncommitted-host.ts');
      writeFileSync(dirtyFile, `export const host = '${badHostWorkingTreeLiteral}';\n`);
      const dirtyRes = invokeRunGitCli(dirtyTree.repo, dirtyTree.home, ['push', 'origin', 'refs/heads/feat/preflight-clean:refs/heads/feat/preflight-clean']);
      const dirtyRemote = gitIn(dirtyTree.repo, ['ls-remote', dirtyTree.remote, 'refs/heads/feat/preflight-clean']).trim();
      const dirtyBlocked = dirtyRes.status === 1
        && dirtyRes.stderr.includes('push ratchet-preflight refused')
        && dirtyRemote === '';

      rmSync(dirtyFile);
      const cleanRes = invokeRunGitCli(dirtyTree.repo, dirtyTree.home, ['push', 'origin', 'refs/heads/feat/preflight-clean:refs/heads/feat/preflight-clean']);
      const cleanRemote = gitIn(dirtyTree.repo, ['ls-remote', dirtyTree.remote, 'refs/heads/feat/preflight-clean']).trim();
      const cleanSucceeded = cleanRes.status === 0 && cleanRemote === `${dirtyTree.headSha}\trefs/heads/feat/preflight-clean`;
      ctx.recorder.event('hand-prepush.working-tree-and-clean', {
        dirtyStatus: dirtyRes.status,
        dirtyBlocked,
        cleanStatus: cleanRes.status,
        cleanSucceeded,
      });

      const checks = {
        hostBlocked,
        modelBlocked,
        resourceBlocked,
        dirtyBlocked,
        cleanSucceeded,
      };
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      if (failed.length > 0) {
        return {
          ok: false,
          reason: `ratchet-preflight failed checks: ${failed.join(', ')}`,
          diff: JSON.stringify({ checks, hostStderr: hostRes.stderr, modelStderr: modelRes.stderr, resourceStderr: resourceRes.stderr, cleanStderr: cleanRes.stderr }),
        };
      }
      return { ok: true };
    },
  },
];
