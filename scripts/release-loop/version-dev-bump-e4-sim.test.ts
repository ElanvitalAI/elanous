// RELEASE-VERSION-DEV-BUMP-1795986088959-37594-E4 simulation universe:
// Proves the dev-bump contract behind PR #40919 (version: 0.3.41-dev.0 across package.json, server.json,
// integrations/acp-registry/elanous/agent.json, and bun.lock) using a real isolated git repo + bare origin remote
// and the real `versionNodeMain(['dev-bump', ...])` entry point:
//   1. End-to-end 0.3.40-dev.0 -> 0.3.41-dev.0 alignment across all 3 manifests + bun.lock, preserving registry fields.
//   2. Re-injecting the same dev-bump after landing is idempotent (0 duplicate PRs, 0 extra commits).
//   3. Failure & edge paths: mismatched bun.lock, unrelated origin/main version, pr-land failure rollback,
//      missing optional agent.json, and devBumpTarget / nextDevVersion boundaries.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devBumpTarget, main as versionNodeMain, nextDevVersion } from './version-node.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function gitExec(cwd: string, ...args: string[]): string {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Sim Bot',
      GIT_AUTHOR_EMAIL: 'sim@example.test',
      GIT_COMMITTER_NAME: 'Sim Bot',
      GIT_COMMITTER_EMAIL: 'sim@example.test',
    },
  });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

const FAKE_BUN = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = process.env.VERSION_NODE_TEST_ROOT || path.dirname(__dirname);
const statePath = path.join(root, 'sim-state.json');
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const args = process.argv.slice(2);
state.calls.push('bun ' + args.join(' '));
fs.writeFileSync(statePath, JSON.stringify(state));

const git = (...argv) => {
  const res = spawnSync('git', argv, {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Sim Bot',
      GIT_AUTHOR_EMAIL: 'sim@example.test',
      GIT_COMMITTER_NAME: 'Sim Bot',
      GIT_COMMITTER_EMAIL: 'sim@example.test',
    },
  });
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout);
    process.exit(res.status || 1);
  }
  return res.stdout.trim();
};

if (args[0] === 'install' && args[1] === '--frozen-lockfile') {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'bun.lock'), 'utf8'));
  if (lock.workspaces[''].version !== pkg.version) {
    console.error('frozen lockfile version mismatch');
    process.exit(1);
  }
  console.log('installed');
  process.exit(0);
}

if (args[0] === 'bin/elanous.mjs' && args[1] === 'gh' && args[2] === 'pr' && args[3] === 'ready') {
  console.log('ready #' + args[4]);
  process.exit(0);
}

if (args[0] === 'bin/elanous.mjs' && args[1] === 'pr' && args[2] === 'land') {
  const titleIdx = args.indexOf('--title');
  const title = titleIdx >= 0 ? args[titleIdx + 1] : 'version bump';
  if (args.includes('--hold')) {
    git('add', '-A');
    git('commit', '-m', title);
    state.prNumber = (state.prNumber || 40918) + 1;
    state.heldHead = git('rev-parse', 'HEAD');
    fs.writeFileSync(statePath, JSON.stringify(state));
    console.log('✓ upsert-ready: https://github.com/example/repo/pull/' + state.prNumber);
    console.log('✓ hold: https://github.com/example/repo/pull/' + state.prNumber);
    process.exit(0);
  }
  if (state.failMerge) {
    console.error('injected merge failure');
    process.exit(1);
  }
  const expectedIdx = args.indexOf('--expected-head');
  const expectedHead = expectedIdx >= 0 ? args[expectedIdx + 1] : null;
  const currentHead = git('rev-parse', 'HEAD');
  if (expectedHead && expectedHead !== currentHead) {
    console.error('head mismatch');
    process.exit(1);
  }
  git('push', 'origin', 'HEAD:refs/heads/main');
  state.merges += 1;
  fs.writeFileSync(statePath, JSON.stringify(state));
  console.log('✓ merge: https://github.com/example/repo/pull/' + state.prNumber);
  process.exit(0);
}

console.error('unexpected bun args: ' + args.join(' '));
process.exit(2);
`;

interface UniverseOptions {
  readonly pkgVersion: string;
  readonly lockVersion?: string;
  readonly withAgent?: boolean;
  readonly failMerge?: boolean;
}

function setupGitUniverse(opts: UniverseOptions) {
  const root = mkdtempSync(join(tmpdir(), 'dev-bump-e4-'));
  dirs.push(root);
  const remote = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const binDir = join(root, 'bin');
  mkdirSync(remote, { recursive: true });
  mkdirSync(repo, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  gitExec(remote, 'init', '--bare', '--initial-branch=main');
  gitExec(repo, 'init', '--initial-branch=main');
  gitExec(repo, 'remote', 'add', 'origin', remote);

  const lockVersion = opts.lockVersion ?? opts.pkgVersion;
  writeFileSync(
    join(repo, 'package.json'),
    `${JSON.stringify({ name: 'elanous', mcpName: 'io.github.ElanvitalAI/elanous', version: opts.pkgVersion, license: 'Apache-2.0' }, null, 2)}\n`,
  );
  writeFileSync(
    join(repo, 'server.json'),
    `${JSON.stringify({
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-09-29/server.schema.json',
      name: 'io.github.ElanvitalAI/elanous',
      version: opts.pkgVersion,
      repository: { url: 'https://github.com/ElanvitalAI/elanous', source: 'github' },
      packages: [{ registryType: 'npm', identifier: 'elanous', version: opts.pkgVersion, transport: { type: 'stdio' } }],
    }, null, 2)}\n`,
  );
  if (opts.withAgent !== false) {
    const agentDir = join(repo, 'integrations', 'acp-registry', 'elanous');
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, 'agent.json'),
      `${JSON.stringify({
        id: 'elanous',
        name: 'Elanous',
        version: opts.pkgVersion,
        authors: ['Elanvital AI'],
        distribution: { npx: { package: `elanous@${opts.pkgVersion}`, args: ['--acp-server'] } },
      }, null, 2)}\n`,
    );
  }
  writeFileSync(
    join(repo, 'bun.lock'),
    `${JSON.stringify({ workspaces: { '': { name: 'elanous', version: lockVersion, dependencies: {} } } }, null, 2)}\n`,
  );

  gitExec(repo, 'add', '-A');
  gitExec(repo, 'commit', '-m', `seed: ${opts.pkgVersion}`);
  gitExec(repo, 'push', '-u', 'origin', 'main');

  const bunPath = join(binDir, 'bun');
  // The fake uses require; do not inherit an enclosing checkout's ESM package type.
  writeFileSync(join(binDir, 'package.json'), '{"type":"commonjs"}\n');
  writeFileSync(bunPath, FAKE_BUN);
  chmodSync(bunPath, 0o755);

  const statePath = join(root, 'sim-state.json');
  writeFileSync(statePath, JSON.stringify({ calls: [], merges: 0, failMerge: opts.failMerge === true }));

  const runNode = (kind: 'dev-bump' | 'prepare-graph-cut', version: string) => {
    const prevPath = process.env.PATH;
    const prevRoot = process.env.VERSION_NODE_TEST_ROOT;
    const prevCtx = process.env.ELANOUS_GRAPH_CONTEXT;
    process.env.PATH = `${binDir}:${prevPath ?? ''}`;
    process.env.VERSION_NODE_TEST_ROOT = root;
    delete process.env.ELANOUS_GRAPH_CONTEXT;
    try {
      return versionNodeMain([kind, '--version', version, '--json'], repo);
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
      if (prevRoot === undefined) delete process.env.VERSION_NODE_TEST_ROOT; else process.env.VERSION_NODE_TEST_ROOT = prevRoot;
      if (prevCtx === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prevCtx;
    }
  };

  const runDevBump = (version: string) => runNode('dev-bump', version);

  const readState = () => JSON.parse(readFileSync(statePath, 'utf8')) as { calls: string[]; merges: number; prNumber?: number };

  return { root, remote, repo, runNode, runDevBump, readState };
}

describe('RELEASE-VERSION-DEV-BUMP-1795986088959-37594-E4 simulation universe', () => {
  test('0.5.1 is cut from a main that still says 0.4.34-dev.0, and main goes on to 0.5.2-dev.0', () => {
    const { repo, runNode, readState } = setupGitUniverse({ pkgVersion: '0.4.34-dev.0' });
    const before = gitExec(repo, 'rev-parse', 'origin/main');
    expect(runNode('prepare-graph-cut', '0.5.1')).toMatchObject({ outcome: 'ok', version: '0.5.1', commit: before });
    expect(readState().merges).toBe(0);
    expect(runNode('dev-bump', '0.5.1')).toMatchObject({ outcome: 'ok', version: '0.5.2-dev.0' });
    expect(readState().merges).toBe(1);
    gitExec(repo, 'fetch', 'origin', 'main');
    for (const file of ['package.json', 'server.json', 'integrations/acp-registry/elanous/agent.json'])
      expect(JSON.parse(gitExec(repo, 'show', `origin/main:${file}`)).version).toBe('0.5.2-dev.0');
  });

  test('1. end-to-end 0.3.40-dev.0 -> 0.4.1-dev.0 aligns package.json, server.json, ACP agent.json, and bun.lock; re-run is idempotent', () => {
    const { repo, runDevBump, readState } = setupGitUniverse({ pkgVersion: '0.3.40-dev.0' });
    const beforeSha = gitExec(repo, 'rev-parse', 'origin/main');

    const first = runDevBump('0.3.40');
    expect(first.outcome, first.error).toBe('ok');
    expect(first.kind).toBe('dev-bump');
    expect(first.version).toBe('0.4.1-dev.0');
    expect(first.pr).toBe(40919);
    expect(first.files).toEqual(['package.json', 'server.json', 'agent.json', 'release/0.4.1-draft.md']);
    expect(first.commit).not.toBe(beforeSha);

    const landedPkg = JSON.parse(gitExec(repo, 'show', 'origin/main:package.json')) as { name: string; version: string; mcpName: string };
    expect(landedPkg).toMatchObject({ name: 'elanous', mcpName: 'io.github.ElanvitalAI/elanous', version: '0.4.1-dev.0' });

    const landedServer = JSON.parse(gitExec(repo, 'show', 'origin/main:server.json')) as {
      $schema: string;
      version: string;
      packages: Array<{ identifier: string; version: string; transport: { type: string } }>;
    };
    expect(landedServer.$schema).toBe('https://static.modelcontextprotocol.io/schemas/2025-09-29/server.schema.json');
    expect(landedServer.version).toBe('0.4.1-dev.0');
    expect(landedServer.packages[0]).toMatchObject({ identifier: 'elanous', version: '0.4.1-dev.0', transport: { type: 'stdio' } });

    const landedAgentRaw = gitExec(repo, 'show', 'origin/main:integrations/acp-registry/elanous/agent.json');
    const landedAgent = JSON.parse(landedAgentRaw) as {
      id: string;
      name: string;
      version: string;
      authors: string[];
      distribution: { npx: { package: string; args: string[] } };
    };
    expect(landedAgent).toEqual({
      id: 'elanous',
      name: 'Elanous',
      version: '0.4.1-dev.0',
      authors: ['Elanvital AI'],
      distribution: { npx: { package: 'elanous@0.4.1-dev.0', args: ['--acp-server'] } },
    });

    const landedLock = JSON.parse(gitExec(repo, 'show', 'origin/main:bun.lock')) as { workspaces: { '': { version: string } } };
    expect(landedLock.workspaces[''].version).toBe('0.4.1-dev.0');

    // Re-injecting the identical dev-bump is 100% idempotent (0 duplicate PRs, 0 extra commits).
    const second = runDevBump('0.3.40');
    expect(second).toMatchObject({ outcome: 'ok', kind: 'dev-bump', version: '0.4.1-dev.0', commit: first.commit, pr: null });
    expect(readState().merges).toBe(1);
    expect(first.commit).toBe(gitExec(repo, 'rev-parse', 'origin/main'));
  }, 120_000);

  test('2. failure & edge paths: bun.lock mismatch, wrong origin/main line, pr-land merge failure, missing agent.json, and version targeting', async () => {
    // (a) Mismatched bun.lock root version fails closed and leaves origin/main untouched.
    const lockMismatch = setupGitUniverse({ pkgVersion: '0.3.40-dev.0', lockVersion: '0.3.39-dev.0' });
    const lockBefore = gitExec(lockMismatch.repo, 'rev-parse', 'origin/main');
    const lockRes = lockMismatch.runDevBump('0.3.40');
    expect(lockRes.outcome).toBe('error');
    expect(lockRes.error).toContain('bun.lock root version 0.3.39-dev.0 is not 0.3.40-dev.0');
    expect(gitExec(lockMismatch.repo, 'rev-parse', 'origin/main')).toBe(lockBefore);
    expect(lockMismatch.readState().merges).toBe(0);

    // (b) RELEASE-DEV-BUMP-AFTER-TAG (#43608): an origin/main left on an OLDER -dev line heals forward
    // to the target instead of refusing — three releases (0.4.5-0.4.7) lost their post-cut dev bump
    // to the old refusal. Both a newer unrelated dev line and an older STABLE main are still refused below.
    const staleLine = setupGitUniverse({ pkgVersion: '0.3.38-dev.0' });
    const staleRes = staleLine.runDevBump('0.3.40');
    expect(staleRes).toMatchObject({ outcome: 'ok', kind: 'dev-bump', version: '0.4.1-dev.0' });
    expect(JSON.parse(gitExec(staleLine.repo, 'show', 'origin/main:package.json')).version).toBe('0.4.1-dev.0');
    expect(JSON.parse(gitExec(staleLine.repo, 'show', 'origin/main:bun.lock')).workspaces[''].version).toBe('0.4.1-dev.0');
    expect(staleLine.readState().merges).toBe(1);

    // (b1) A newer unrelated dev line refuses to bump and makes zero writes.
    const wrongLine = setupGitUniverse({ pkgVersion: '0.3.41-dev.0' });
    const wrongBefore = gitExec(wrongLine.repo, 'rev-parse', 'origin/main');
    const wrongRes = wrongLine.runDevBump('0.3.40');
    expect(wrongRes.outcome).toBe('error');
    expect(wrongRes.error).toContain('origin/main version 0.3.41-dev.0 is not 0.3.40 (target 0.4.1-dev.0)');
    expect(gitExec(wrongLine.repo, 'rev-parse', 'origin/main')).toBe(wrongBefore);
    expect(wrongLine.readState().merges).toBe(0);

    // (b2) An origin/main on an older STABLE line than the target still refuses and makes zero writes.
    const olderStableLine = setupGitUniverse({ pkgVersion: '0.3.38' });
    const olderStableBefore = gitExec(olderStableLine.repo, 'rev-parse', 'origin/main');
    const olderStableRes = olderStableLine.runDevBump('0.3.40');
    expect(olderStableRes.outcome).toBe('error');
    expect(olderStableRes.error).toContain('origin/main version 0.3.38 is not 0.3.40 (target 0.4.1-dev.0)');
    expect(gitExec(olderStableLine.repo, 'rev-parse', 'origin/main')).toBe(olderStableBefore);
    expect(olderStableLine.readState().merges).toBe(0);

    // (c) pr-land merge failure leaves origin/main preserved at 0.3.40-dev.0.
    const mergeFail = setupGitUniverse({ pkgVersion: '0.3.40-dev.0', failMerge: true });
    const mergeBefore = gitExec(mergeFail.repo, 'rev-parse', 'origin/main');
    const mergeRes = mergeFail.runDevBump('0.3.40');
    expect(mergeRes.outcome).toBe('error');
    expect(mergeRes.error).toContain('dev-bump pinned pr land failed');
    expect(gitExec(mergeFail.repo, 'rev-parse', 'origin/main')).toBe(mergeBefore);
    expect(JSON.parse(gitExec(mergeFail.repo, 'show', 'origin/main:package.json')).version).toBe('0.3.40-dev.0');

    // (d) Missing optional ACP agent.json still aligns package.json and server.json cleanly.
    const noAgent = setupGitUniverse({ pkgVersion: '0.3.40-dev.0', withAgent: false });
    const noAgentRes = noAgent.runDevBump('0.3.40');
    expect(noAgentRes).toMatchObject({ outcome: 'ok', version: '0.4.1-dev.0', files: ['package.json', 'server.json', 'release/0.4.1-draft.md'] });
    expect(JSON.parse(gitExec(noAgent.repo, 'show', 'origin/main:server.json')).version).toBe('0.4.1-dev.0');

    // (e) Version targeting boundaries: policy release-line transition vs patch fallback + invalid version rejection.
    expect(nextDevVersion('0.3.40')).toBe('0.4.1-dev.0');
    expect(devBumpTarget('0.3.40', [])).toBe('0.4.1-dev.0');
    expect(devBumpTarget('0.3.40', ['0.3.40', '0.4.1'])).toBe('0.4.1-dev.0');
    expect(devBumpTarget('0.3.39', [])).toBe('0.3.40-dev.0');
    expect(devBumpTarget('0.4.1', [])).toBe('0.4.2-dev.0');
    expect(() => nextDevVersion('not-a-version')).toThrow('invalid release version');
  }, 120_000);
});
