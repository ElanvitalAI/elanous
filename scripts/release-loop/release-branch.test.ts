import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { baseVersion, isReleaseVersion, nextPrereleaseVersion, prereleaseKind } from './release-version.js';
import { cutReleaseBranchForRun, main as versionNode, nextDevVersion } from './version-node.js';
import { cutReleaseBranch } from './cut-branch.js';
import { refreshReleaseBranchTip, resumeReleaseRun } from './resume-release.js';
import { labelPrerelease } from './publish-node.js';
import { parseOptions as gateOptions } from './gate-node.js';
import { debug } from '../../src/debug/log.js';
import { TRACEABLE_RELEASE_JSON } from './gate-closure.js';
import './resume-test-traffic.js';
import { createTempGitRemote } from '../../src/ux-sim/temp-git-remote.js';
import { withFakeBins } from '../../src/ux-sim/fake-bin.js';

const releaseSnapshot = {
  graphSha: createHash('sha256').update(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'))).digest('hex'),
  recipesSha: createHash('sha256').update(readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'))).digest('hex'),
};

// RELEASE-BRANCH ⊕ RELEASE-REHEARSAL-RC (10-06): real git against a temporary bare origin; install is injected and
// nothing is published.
setDefaultTimeout(60_000);

const GIT_ENV = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'] as const;
const saved: Partial<Record<(typeof GIT_ENV)[number], string | undefined>> = {};
let home = '';

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'release-branch-home-')));
  writeFileSync(join(home, 'gitconfig'), '[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  for (const key of GIT_ENV) saved[key] = process.env[key];
  Object.assign(process.env, { GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
});
afterAll(() => {
  for (const key of GIT_ENV) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  rmSync(home, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function writeVersion(tree: string, version: string): void {
  writeFileSync(join(tree, 'package.json'), `${JSON.stringify({ name: 'fixture', version }, null, 2)}\n`);
  writeFileSync(join(tree, 'bun.lock'), JSON.stringify({ workspaces: { '': { name: 'fixture', version, dependencies: {} } } }));
}

function addResumeRuntimeDirs(root: string): void {
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  mkdirSync(join(root, 'apps', 'pwa', 'node_modules'), { recursive: true });
}

/** Shared temp-git-remote device supplies an isolated local origin and seat/release clones. */
function fixture(mainVersion = '0.2.18-dev.3') {
  const remote = createTempGitRemote();
  const { root, remote: origin, seed: seat, checkout: repo } = remote;
  const git = (cwd: string, ...args: string[]) => remote.git(cwd, args);
  git(seat, 'config', 'user.name', 'fixture');
  git(seat, 'config', 'user.email', 'fixture@example.invalid');
  writeVersion(seat, mainVersion);
  mkdirSync(join(seat, 'src'));
  writeFileSync(join(seat, 'src', 'a.ts'), 'export const a = 1;\n');
  const releaseDir = join(seat, 'graphs/release');
  mkdirSync(releaseDir, { recursive: true });
  for (const name of ['release-loop.yaml', 'recipes.yaml']) {
    copyFileSync(join(import.meta.dir, '../../graphs/release', name), join(releaseDir, name));
  }
  git(seat, 'add', '-A');
  git(seat, 'commit', '-m', 'fixture main');
  git(seat, 'push', 'origin', 'main');
  git(repo, 'fetch', 'origin', 'main');
  git(repo, 'reset', '--hard', 'origin/main');
  const land = (file: string, body: string) => {
    git(seat, 'pull', '--ff-only', 'origin', 'main');
    writeFileSync(join(seat, 'src', file), body);
    git(seat, 'add', '-A');
    git(seat, 'commit', '-m', `land ${file}`);
    git(seat, 'push', 'origin', 'HEAD:main');
    return git(seat, 'rev-parse', 'HEAD');
  };
  const versionOn = (ref: string) => (JSON.parse(git(origin, 'show', `${ref}:package.json`)) as { version: string }).version;
  return { root, origin, seat, repo, git, land, versionOn, done: remote.cleanup };
}

test('release versions: stable or rc/alpha/beta; the next free prerelease number comes from branches and tags', () => {
  for (const ok of ['0.2.18', '0.2.18-rc.0', '1.0.0-beta.12', '0.2.18-alpha.3']) expect(isReleaseVersion(ok)).toBe(true);
  for (const bad of ['0.2.18-dev.1', '0.2.18-rc', '0.2.18-rc.01', '00.2.18', 'v0.2.18', '0.2.18-rc.1/x']) expect(isReleaseVersion(bad)).toBe(false);
  expect(baseVersion('0.2.18-rc.4')).toBe('0.2.18');
  expect(prereleaseKind('0.2.18')).toBeNull();
  expect(prereleaseKind('0.2.18-beta.1')).toBe('beta');
  expect(nextPrereleaseVersion('0.2.18', 'rc', [])).toBe('0.2.18-rc.0');
  expect(nextPrereleaseVersion('0.2.18', 'rc', ['release/0.2.18-rc.0', 'refs/tags/v0.2.18-rc.3^{}', 'v0.2.18-beta.9', 'release/0.2.181-rc.7'])).toBe('0.2.18-rc.4');
  expect(() => nextPrereleaseVersion('0.2.18-rc.0', 'rc', [])).toThrow('x.y.z');
  expect(nextDevVersion('0.2.18-rc.2')).toBe('0.2.19-dev.0');
});

test('RELEASE-BRANCH: the bump lands only on release/<v>; main keeps -dev.N and a later main landing never moves the cut', () => {
  const f = fixture();
  try {
    const installs: string[] = [];
    const mainAtCut = git(f.origin, 'rev-parse', 'main');
    const cut = cutReleaseBranchForRun(f.repo, '0.2.18', { install: (tree) => { installs.push(tree); }, freeze: () => null });
    expect(cut).toMatchObject({ outcome: 'ok', kind: 'release', version: '0.2.18', branch: 'release/0.2.18', base: mainAtCut });
    expect(installs).toHaveLength(1);
    expect(git(f.origin, 'rev-parse', 'release/0.2.18')).toBe(cut.commit!);
    expect(f.versionOn('release/0.2.18')).toBe('0.2.18');
    expect(git(f.origin, 'rev-parse', `${cut.commit}^`)).toBe(mainAtCut);
    expect(f.versionOn('main')).toBe('0.2.18-dev.3');
    expect(git(f.origin, 'rev-parse', 'main')).toBe(mainAtCut);
    expect(git(f.origin, 'log', '-1', '--format=%s', 'release/0.2.18')).toBe('release: 0.2.18');
    // main keeps landing during the run; a re-run (resume) reuses the branch tip, not main HEAD.
    f.land('b.ts', 'export const b = 2;\n');
    const again = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => { throw new Error('must not install again'); }, freeze: () => null });
    expect(again).toMatchObject({ outcome: 'ok', commit: cut.commit, existing: true });
    expect(git(f.repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    // A same-named branch from another history (fork point not on this -dev line) is not adopted.
    const stray = join(f.root, 'stray');
    git(f.root, 'init', '-b', 'main', stray);
    writeVersion(stray, '0.2.19');
    git(stray, 'add', '-A');
    git(stray, 'commit', '-m', 'stray');
    git(stray, 'push', f.origin, 'HEAD:refs/heads/release/0.2.19');
    expect(() => cutReleaseBranchForRun(f.repo, '0.2.19', { install: () => {}, freeze: () => null })).toThrow();
  } finally { f.done(); }
});

test('RELEASE-NODE-IDEMPOTENT: a graph run reuses only its owned release branch across resume attempts', () => {
  const f = fixture();
  try {
    const first = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null, runId: 'run-one', root: f.root });
    expect(first).toMatchObject({ outcome: 'ok', artifactOwner: { runId: 'run-one', attempt: 0 } });
    expect(git(f.origin, 'log', '-1', '--format=%B', 'release/0.2.18')).toContain('Elanous-Release-Run: run-one');
    const attempts = join(f.root, 'release', '0.2.18', 'resume-attempts');
    mkdirSync(attempts, { recursive: true });
    writeFileSync(join(attempts, 'run-one.json'), JSON.stringify({ version: '0.2.18', runId: 'run-one', attempts: ['2026-10-23T00:00:00.000Z'] }));
    const again = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => { throw new Error('duplicate install'); }, freeze: () => null,
      runId: 'run-one', root: f.root });
    expect(again).toMatchObject({ existing: true, commit: first.commit, artifactOwner: { runId: 'run-one', attempt: 0 } });
    expect(git(f.origin, 'rev-parse', 'release/0.2.18')).toBe(first.commit!);
  } finally { f.done(); }
});

test('RELEASE-NODE-IDEMPOTENT: a foreign run is backed up and refused without moving any remote release ref', () => {
  const f = fixture();
  try {
    const first = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null, runId: 'run-one', root: f.root });
    const backup = `release-backup/0.2.18/${first.commit}`;
    const refuse = () => cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => { throw new Error('must not install'); }, freeze: () => null,
      runId: 'run-two', root: f.root });
    expect(refuse).toThrow(`preserved ${first.commit} at ${backup}`);
    expect(git(f.origin, 'rev-parse', 'release/0.2.18')).toBe(first.commit!);
    expect(git(f.origin, 'rev-parse', backup)).toBe(first.commit!);
    expect(refuse).toThrow('refusing to replace a foreign release branch');
    expect(git(f.origin, 'rev-parse', backup)).toBe(first.commit!);
  } finally { f.done(); }
});

test('RELEASE-NODE-IDEMPOTENT: a legacy tip belongs to the same run only when its saved successful node records that exact tip', () => {
  const f = fixture();
  try {
    const legacy = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null });
    const runFile = join(f.root, 'graph-runs', 'release-loop', 'legacy-run.json');
    mkdirSync(join(f.root, 'graph-runs', 'release-loop'), { recursive: true });
    const legacyOutput = (commit: string) => ({ nodeId: 'version-release', ok: true,
      output: JSON.stringify({ outcome: 'ok', version: '0.2.18', branch: 'release/0.2.18', commit }) });
    const oldOutput = legacyOutput('a'.repeat(40));
    const latestOutput = { ...legacyOutput(legacy.commit!), output: `${oldOutput.output}\n${legacyOutput(legacy.commit!).output}\n` };
    writeFileSync(runFile, JSON.stringify({ graphId: 'release-loop', runId: 'legacy-run', input: { version: '0.2.18', branchCut: true },
      nodes: [oldOutput, latestOutput] }));
    const attempts = join(f.root, 'release', '0.2.18', 'resume-attempts');
    mkdirSync(attempts, { recursive: true });
    writeFileSync(join(attempts, 'legacy-run.json'), JSON.stringify({ version: '0.2.18', runId: 'legacy-run', attempts: ['2026-10-23T00:00:00.000Z'] }));
    const reused = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null, runId: 'legacy-run', root: f.root });
    expect(reused).toMatchObject({ existing: true, commit: legacy.commit, artifactOwner: { runId: 'legacy-run', attempt: 0 } });
    const priorRoot = process.env.ELANOUS_STATE_DIR;
    const priorContext = process.env.ELANOUS_GRAPH_CONTEXT;
    try {
      process.env.ELANOUS_STATE_DIR = f.root;
      process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ runId: 'legacy-run', input: { version: '0.2.18', branchCut: true } });
      expect(versionNode(['release', '--json'], f.repo)).toMatchObject({ outcome: 'ok', existing: true, commit: legacy.commit,
        artifactOwner: { runId: 'legacy-run', attempt: 0 } });
    } finally {
      if (priorRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorRoot;
      if (priorContext === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = priorContext;
    }
    writeFileSync(runFile, JSON.stringify({ graphId: 'release-loop', runId: 'legacy-run', input: { version: '0.2.18', branchCut: true },
      nodes: [legacyOutput('a'.repeat(40)), legacyOutput('b'.repeat(40))] }));
    expect(() => cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null, runId: 'legacy-run', root: f.root }))
      .toThrow('refusing to replace a foreign release branch');
  } finally { f.done(); }
});

test('RELEASE-BRANCH: a repair appended with cut-branch --append becomes the tip a resumed run reads', () => {
  const f = fixture();
  try {
    const cut = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null });
    const fix = f.land('fix.ts', 'export const fix = true;\n');
    cutReleaseBranch({ version: '0.2.18', base: cut.base!, pick: [fix], append: true, repoRoot: f.repo, log: () => {} });
    const tip = git(f.origin, 'rev-parse', 'release/0.2.18');
    expect(tip).not.toBe(cut.commit);
    expect(git(f.origin, 'show', `${tip}:src/fix.ts`)).toBe('export const fix = true;');
    expect(f.versionOn('main')).toBe('0.2.18-dev.3');
    expect(cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null })).toMatchObject({ commit: tip, existing: true });

    // The failed run's saved version-release output is re-pointed (fast-forward only, backed up).
    const state = join(f.root, 'state');
    const runFile = join(state, 'graph-runs', 'release-loop', 'run-1.json');
    mkdirSync(join(state, 'graph-runs', 'release-loop'), { recursive: true });
    const recorded = { outcome: 'ok', kind: 'release', version: '0.2.18', commit: cut.commit, pr: null, branch: 'release/0.2.18' };
    writeFileSync(runFile, JSON.stringify({ graphId: 'release-loop', runId: 'run-1', status: 'failed', input: { version: '0.2.18', branchCut: true }, path: ['version-release', 'cutoff', 'gate'],
      nodes: [{ nodeId: 'version-release', ok: true, exit: 0, executed: true, output: `log line\n${JSON.stringify(recorded)}\n` },
        { nodeId: 'cutoff', ok: true, exit: 0, executed: true, output: '{"outcome":"ok"}' }, { nodeId: 'gate', ok: false, exit: 1, executed: true, output: '{"outcome":"fail"}' }],
      executed: 3, dryRun: false, statePath: runFile }));
    const refreshed = refreshReleaseBranchTip('run-1', { root: state, repo: f.repo });
    expect(refreshed).toMatchObject({ changed: true, from: cut.commit, to: tip, branch: 'release/0.2.18' });
    expect(JSON.parse(readFileSync(refreshed.backup!, 'utf8')).nodes[0].output).toContain(cut.commit!);
    const after = JSON.parse(readFileSync(runFile, 'utf8')) as { nodes: Array<{ output: string }> };
    const last = JSON.parse(after.nodes[0]!.output.trim().split('\n').at(-1)!) as { commit: string; refreshedFrom: string };
    expect([last.commit, last.refreshedFrom]).toEqual([tip, cut.commit!]);
    expect(refreshReleaseBranchTip('run-1', { root: state, repo: f.repo })).toMatchObject({ changed: false, to: tip });
  } finally { f.done(); }
});

test('RELEASE-BRANCH resume refuses a non-fast-forward tip, a run that is not failed, and a restart at version-release', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-'));
  addResumeRuntimeDirs(root);
  try {
    const runFile = join(root, 'graph-runs', 'release-loop', 'r.json');
    mkdirSync(join(root, 'graph-runs', 'release-loop'), { recursive: true });
    const write = (status: string, input: Record<string, unknown> = { version: '0.2.18-rc.0', branchCut: true }, branch: string | undefined = 'release/0.2.18-rc.0') => writeFileSync(runFile, JSON.stringify({ graphId: 'release-loop', runId: 'r', status, input, path: ['version-release', 'cutoff', 'gate', 'prepare', 'npm-publish'],
      nodes: [{ nodeId: 'version-release', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', version: '0.2.18-rc.0', commit: 'a'.repeat(40), ...(branch ? { branch } : {}) }) },
        ...['cutoff', 'gate', 'prepare'].map((nodeId) => ({ nodeId, ok: true, exit: 0, executed: true, output: '{"outcome":"ok"}' })),
        { nodeId: 'npm-publish', ok: false, exit: 1, executed: true, output: '{"outcome":"fail"}' }],
      executed: 1, dryRun: false, statePath: runFile, graphSnapshot: releaseSnapshot }));
    const git = (args: string[]) => args[0] === 'ls-remote' ? `${'b'.repeat(40)}\trefs/heads/release/0.2.18-rc.0` : args[0] === 'rev-parse' ? 'b'.repeat(40) : '';
    // A main-cut or --cut-commit run has no branch of its own: never re-pointed at a same-named branch.
    write('failed', { version: '0.2.18-rc.0' }, undefined);
    expect(() => refreshReleaseBranchTip('r', { root, git, isAncestor: () => true })).toThrow('was not cut as release/0.2.18-rc.0');
    write('failed', { version: '0.2.18-rc.0', cutCommit: 'a'.repeat(40) }, 'release/0.2.18-rc.0');
    expect(refreshReleaseBranchTip('r', { root, git, isAncestor: () => true })).toMatchObject({ version: '0.2.18-rc.0',
      branch: 'cut-commit', from: 'a'.repeat(40), to: 'a'.repeat(40), changed: false });
    write('failed');
    expect(() => refreshReleaseBranchTip('r', { root, git, isAncestor: () => false })).toThrow('does not descend');
    const original = readFileSync(runFile, 'utf8');
    let graphs = 0;
    // A moved tip invalidates nodes built from the old one (gate verdict, prepared archive): no restart after gate.
    expect(() => refreshReleaseBranchTip('r', { root, git, isAncestor: () => true }, 'npm-publish')).toThrow('resume at gate or earlier');
    await expect(resumeReleaseRun({ runId: 'r', from: 'nope' }, { root, git, isAncestor: () => true, graph: async () => { graphs++; return {} as never; } })).rejects.toThrow('not a node on the saved path');
    expect(readFileSync(runFile, 'utf8')).toBe(original);
    await expect(resumeReleaseRun({ runId: 'r', from: 'version-release' }, { root, git, isAncestor: () => true, graph: async () => { graphs++; return {} as never; } })).rejects.toThrow('would cut again');
    expect(readFileSync(runFile, 'utf8')).toBe(original);
    const commandRoot = join(root, 'command-root');
    addResumeRuntimeDirs(commandRoot);
    mkdirSync(join(commandRoot, 'graphs', 'release'), { recursive: true });
    for (const name of ['release-loop.yaml', 'recipes.yaml']) {
      copyFileSync(join(import.meta.dir, '../../graphs/release', name), join(commandRoot, 'graphs', 'release', name));
    }
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate', commandRoot }, { root, git, commandRootGit: git, isAncestor: () => true,
      graph: async (_path, options) => { graphs++; expect(options).toMatchObject({ resumeRunId: 'r', fromNodeId: 'gate', pinChildUniverse: true }); return { status: 'done', runId: 'r' } as never; } });
    expect(resumed.tip).toMatchObject({ changed: true, to: 'b'.repeat(40) });
    expect(graphs).toBe(1);
    write('budget-exceeded');
    await expect(resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git, isAncestor: () => true }))
      .rejects.toThrow('use --resume-budget-exceeded --reason');
    await expect(resumeReleaseRun({ runId: 'r', from: 'gate', resumeBudgetExceeded: true }, { root, git, isAncestor: () => true }))
      .rejects.toThrow('--resume-budget-exceeded requires --reason');
    write('done');
    expect(() => refreshReleaseBranchTip('r', { root, git })).toThrow('only a failed or paused run');
    expect(() => refreshReleaseBranchTip('../r', { root, git })).toThrow('invalid run id');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('moved tip in the early export graph cannot resume at gate and skip leak-check', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-early-export-resume-'));
  try {
    const runFile = join(root, 'graph-runs', 'release-loop', 'r.json');
    mkdirSync(join(root, 'graph-runs', 'release-loop'), { recursive: true });
    writeFileSync(runFile, JSON.stringify({ graphId: 'release-loop', runId: 'r', status: 'failed',
      input: { version: '0.2.18', branchCut: true },
      path: ['version-release', 'cutoff', 'checklist-gate', 'export-check', 'prefetch', 'gate', 'failed'],
      nodes: [{ nodeId: 'version-release', ok: true, output: JSON.stringify({ outcome: 'ok', version: '0.2.18',
        branch: 'release/0.2.18', commit: 'a'.repeat(40) }) }],
    }));
    const git = (args: string[]) => args[0] === 'ls-remote' ? `${'b'.repeat(40)}\trefs/heads/release/0.2.18` : args[0] === 'rev-parse' ? 'b'.repeat(40) : '';
    expect(() => refreshReleaseBranchTip('r', { root, git, isAncestor: () => true }, 'gate'))
      .toThrow('resume at export-check or earlier');
    expect(JSON.parse(readFileSync(runFile, 'utf8')).nodes[0].output).toContain('a'.repeat(40));
    expect(refreshReleaseBranchTip('r', { root, git, isAncestor: () => true }, 'export-check'))
      .toMatchObject({ changed: true, from: 'a'.repeat(40), to: 'b'.repeat(40) });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GATE-REUSE-BY-DIFF: a current-graph export-check resume plans the later gate carry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-export-carry-'));
  addResumeRuntimeDirs(root);
  try {
    const old = 'a'.repeat(40), tip = 'b'.repeat(40), version = '0.2.18';
    const runFile = join(root, 'graph-runs/release-loop/r.json');
    const releaseDir = join(root, 'release', version);
    mkdirSync(join(root, 'graph-runs/release-loop'), { recursive: true });
    mkdirSync(releaseDir, { recursive: true });
    writeFileSync(runFile, JSON.stringify({ graphId: 'release-loop', runId: 'r', status: 'failed',
      input: { version, branchCut: true }, path: ['version-release', 'export-check', 'prefetch', 'gate', 'failed'],
      nodes: [{ nodeId: 'version-release', ok: true, output: JSON.stringify({ outcome: 'ok', version, branch: `release/${version}`, commit: old }) }],
      graphSnapshot: releaseSnapshot,
    }));
    writeFileSync(join(releaseDir, 'gate-failures.json'), JSON.stringify({ commit: old, failures: [] }));
    writeFileSync(join(releaseDir, 'gate-verdict.json'), JSON.stringify({ commit: old, outcome: 'ok' }));
    const git = (args: string[]) => args[0] === 'ls-remote' ? `${tip}\trefs/heads/release/${version}` : args[0] === 'rev-parse' ? tip
      : args[0] === 'diff' ? 'README.md\n' : '';
    const result = await resumeReleaseRun({ runId: 'r', from: 'export-check' }, { root, ledgerRoot: root, git,
      isAncestor: () => true, closureTree: () => ({ files: ['src/a.test.ts'], read: () => '', preload: [] }),
      graph: (async () => ({ status: 'done', runId: 'r' })) as never });
    expect(result.partial).toEqual({ requested: true, applied: true, files: 0, plannedFiles: [], priorCommit: old, auto: true });
    expect(JSON.parse(readFileSync(join(releaseDir, 'gate-partial.json'), 'utf8'))).toMatchObject({ kind: 'carry', forCommit: tip, files: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('RELEASE-APPEND-SCOPE-SKIP: export-check resume plans only the verified JSON reader test', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-json-partial-'));
  addResumeRuntimeDirs(root);
  try {
    const old = 'a'.repeat(40), tip = 'b'.repeat(40), version = '0.2.34';
    const releaseDir = join(root, 'release', version);
    mkdirSync(join(root, 'graph-runs/release-loop'), { recursive: true });
    mkdirSync(releaseDir, { recursive: true });
    const runFile = join(root, 'graph-runs/release-loop/r.json');
    const savedRun = { graphId: 'release-loop', runId: 'r', status: 'failed',
      input: { version, branchCut: true }, path: ['version-release', 'export-check', 'prefetch', 'gate', 'failed'],
      nodes: [{ nodeId: 'version-release', ok: true, output: JSON.stringify({ outcome: 'ok', version, branch: `release/${version}`, commit: old }) }],
      graphSnapshot: releaseSnapshot,
    };
    writeFileSync(runFile, JSON.stringify(savedRun));
    writeFileSync(join(releaseDir, 'gate-failures.json'), JSON.stringify({ commit: old, failures: [] }));
    const reader = "import issues from './known-issues-0.2.33-approved.json'; export { issues };";
    const files: Record<string, string> = {
      [TRACEABLE_RELEASE_JSON]: '[]',
      'scripts/release-loop/known-issues-node.ts': reader,
      'scripts/release-loop/known-issues-node.test.ts': "import { spawnSync } from 'node:child_process'; import { join } from 'node:path'; test('reader', () => spawnSync('bun', [join(import.meta.dir, 'known-issues-node.ts')]));",
      'src/unrelated.test.ts': "test('other', () => true);",
    };
    const git = (args: string[]) => args[0] === 'ls-remote' ? `${tip}\trefs/heads/release/${version}` : args[0] === 'rev-parse' ? tip
      : args[0] === 'diff' ? `${TRACEABLE_RELEASE_JSON}\n` : '';
    const result = await resumeReleaseRun({ runId: 'r', from: 'export-check' }, { root, ledgerRoot: root, git,
      isAncestor: () => true, closureTree: () => ({ files: Object.keys(files), read: (file) => files[file], preload: [] }),
      graph: (async () => ({ status: 'done', runId: 'r' })) as never });
    expect(result.partial).toMatchObject({ requested: true, applied: true, files: 1, priorCommit: old, auto: true });
    expect(JSON.parse(readFileSync(join(releaseDir, 'gate-partial.json'), 'utf8'))).toMatchObject({
      forCommit: tip, files: ['scripts/release-loop/known-issues-node.test.ts'],
    });
    // A test that only opens the JSON cannot prove the production reader still works.
    files['scripts/release-loop/known-issues-node.test.ts'] =
      "import { readFileSync } from 'node:fs'; import { join } from 'node:path'; test('direct', () => readFileSync(join(import.meta.dir, 'known-issues-0.2.33-approved.json'), 'utf8'));";
    writeFileSync(runFile, JSON.stringify(savedRun));
    const directOnly = await resumeReleaseRun({ runId: 'r', from: 'export-check' }, { root, ledgerRoot: root, git,
      isAncestor: () => true, closureTree: () => ({ files: Object.keys(files), read: (file) => files[file], preload: [] }),
      graph: (async () => ({ status: 'done', runId: 'r' })) as never });
    expect(directOnly.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('production reader reaches no verified test') });
    expect(() => readFileSync(join(releaseDir, 'gate-partial.json'), 'utf8')).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('RELEASE-REHEARSAL-RC: an rc branch is cut from main -dev.N and main is untouched; the dev bump is skipped', () => {
  const f = fixture();
  try {
    const mainBefore = git(f.origin, 'rev-parse', 'main');
    const rc = cutReleaseBranchForRun(f.repo, '0.2.18-rc.0', { install: () => {}, freeze: () => null });
    expect(rc).toMatchObject({ outcome: 'ok', version: '0.2.18-rc.0', branch: 'release/0.2.18-rc.0' });
    expect(f.versionOn('release/0.2.18-rc.0')).toBe('0.2.18-rc.0');
    expect(git(f.origin, 'rev-parse', 'main')).toBe(mainBefore);
    expect(() => cutReleaseBranchForRun(f.repo, '0.2.19', { install: () => {}, freeze: () => null })).toThrow('is not 0.2.19-dev.N');
    // An rc number is used once: a second run that picked the same number refuses instead of reusing another run's cut.
    expect(() => cutReleaseBranchForRun(f.repo, '0.2.18-rc.0', { install: () => {}, freeze: () => null })).toThrow('already exists');
    const previous = process.env.ELANOUS_GRAPH_CONTEXT;
    process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '0.2.18-rc.0', branchCut: true }, outputs: { 'version-release': { commit: rc.commit } } });
    try {
      expect(versionNode(['dev-bump', '--json'], f.repo)).toMatchObject({ outcome: 'ok', kind: 'dev-bump', skipped: 'prerelease', commit: null });
    } finally { if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = previous; }
    expect(git(f.origin, 'rev-parse', 'main')).toBe(mainBefore);
  } finally { f.done(); }
});

test('RELEASE-BRANCH: a freeze that is on stops a new branch cut (the emergency stop); --force-freeze cuts anyway', () => {
  const f = fixture();
  try {
    const freeze = () => ({ reason: 'emergency', startedAt: '2026-10-06T00:00:00.000Z', until: null, by: 'OP' });
    expect(() => cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze })).toThrow('동결 중 · emergency');
    expect(git(f.repo, 'ls-remote', '--heads', 'origin', 'refs/heads/release/0.2.18')).toBe('');
    const forced = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze, forceFreeze: true });
    expect(forced).toMatchObject({ outcome: 'ok', branch: 'release/0.2.18' });
    // Reusing an existing cut passes the same emergency stop.
    expect(() => cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze })).toThrow('동결 중 · emergency');
    expect(cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null })).toMatchObject({ commit: forced.commit, existing: true });
  } finally { f.done(); }
});

test('RELEASE-BRANCH: a real child records the branch-cut command fingerprint and PID', async () => {
  const f = fixture();
  try {
    const cut = cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null });
    const probe = join(f.root, 'probe');
    const state = join(f.root, 'state');
    mkdirSync(probe);
    writeFileSync(join(probe, 'vr.json'), `${JSON.stringify({ outcome: 'ok', kind: 'release', version: '0.2.18', commit: cut.commit, pr: null, branch: 'release/0.2.18' })}\n`);
    writeFileSync(join(probe, 'gate.js'), [
      "const fs = require('node:fs');",
      'const loc = process.env.ELANOUS_GRAPH_CONTEXT;',
      "const ctx = JSON.parse(loc.trim().startsWith('{') ? loc : fs.readFileSync(loc, 'utf8'));",
      "console.log(JSON.stringify({ outcome: 'fail', commit: ctx.outputs['version-release'].commit }));",
      'process.exit(1);',
    ].join('\n'));
    writeFileSync(join(probe, 'release-loop.yaml'), ['graph_id: release-branch-probe', 'version: 1', 'entry_node: version-release', 'terminal_nodes: [done, failed]', 'nodes:',
      "  - { node_id: version-release, kind: git, recipe: 'cmd:vr', max_visits: 1 }", "  - { node_id: gate, kind: gate, recipe: 'cmd:gate', max_visits: 1 }",
      '  - { node_id: done, kind: gate, max_visits: 1 }', '  - { node_id: failed, kind: gate, max_visits: 1 }', 'edges:',
      '  - { from: version-release, on: outcome, map: { ok: gate, fail: failed, error: failed } }',
      '  - { from: gate, on: outcome, map: { ok: done, fail: failed, error: failed } }', ''].join('\n'));
    writeFileSync(join(probe, 'recipes.yaml'), `vr:\n  command: 'cat ${join(probe, 'vr.json')}'\n  timeout_ms: 30000\ngate:\n  command: 'bun ${join(probe, 'gate.js')}'\n  timeout_ms: 30000\n`);
    const { runGraph } = await import('../../src/graph-runner/runner.js');
    // Keep the graph-runner's Bash child real (PID/fingerprint contract); fake only the fixture file read.
    await withFakeBins({ cat: { stdout: `${JSON.stringify({ outcome: 'ok', kind: 'release', version: '0.2.18', commit: cut.commit, pr: null, branch: 'release/0.2.18' })}\n` } }, async (fakeBins) => {
      const first = await runGraph(join(probe, 'release-loop.yaml'), { input: { version: '0.2.18', previousVersion: '0.2.17', branchCut: true }, deps: { root: state } });
      expect(first.status).toBe('failed');
      expect(JSON.stringify(first.nodes.find((node) => node.nodeId === 'gate')!.output)).toContain(cut.commit!);
      const expectedArgvSha256 = createHash('sha256').update(JSON.stringify(['/bin/bash', '-c', `cat ${join(probe, 'vr.json')}`])).digest('hex');
      const realDispatch = debug.events(500).find((entry) => entry.category === 'graph.run' && entry.event === 'command-dispatch' &&
        (entry.data as { runId?: string; nodeId?: string }).runId === first.runId &&
        (entry.data as { nodeId?: string }).nodeId === 'version-release');
      const realSpawn = debug.events(500).find((entry) => entry.category === 'graph.run' && entry.event === 'command-spawn' &&
        (entry.data as { runId?: string; nodeId?: string }).runId === first.runId &&
        (entry.data as { nodeId?: string }).nodeId === 'version-release');
      const spawnedPid = (realSpawn?.data as { pid?: number } | undefined)?.pid;
      expect(typeof spawnedPid).toBe('number');
      expect(Number(spawnedPid) > 0).toBe(true);
      expect(realDispatch?.data).toMatchObject({ nodeId: 'version-release', recipe: 'cmd:vr', argvSha256: expectedArgvSha256, pid: null });
      expect(realSpawn?.data).toMatchObject({ nodeId: 'version-release', recipe: 'cmd:vr', argvSha256: expectedArgvSha256,
        pid: expect.any(Number) });
      expect(fakeBins.calls().filter((call) => call.name === 'cat')).toHaveLength(1);
    });
  } finally { f.done(); }
});

test('RELEASE-BRANCH: the real release graph, failed at gate and resumed after --append, hands every later node the repaired tip', async () => {
  const f = fixture();
  try {
    const state = join(f.root, 'state');
    const seen: Array<{ nodeId: string; commit: unknown; context: string; command: string }> = [];
    let failNode = 'gate';
    // Node commands are not executed: version-release runs the real branch cut; every other node records the context
    // handed to it and selected nodes fail once. Repeated resumes exercise repair at successive release stages.
    const runBash = async (body: string, opts: { env?: NodeJS.ProcessEnv }) => {
      const contextPath = opts.env!.ELANOUS_GRAPH_CONTEXT!;
      const raw = readFileSync(contextPath, 'utf8');
      const context = JSON.parse(raw) as { nodeId: string; outputs: Record<string, { commit?: unknown } | null> };
      if (context.nodeId === 'version-release' || context.nodeId === 'cut-branch') {
        return { exitCode: 0, stderr: '', stdout: `${JSON.stringify(cutReleaseBranchForRun(f.repo, '0.2.18', { install: () => {}, freeze: () => null }))}\n` };
      }
      // The pod prebuild node is outside this branch-repair contract: pass without recording.
      if (context.nodeId === 'gate-image-prebuild') {
        return { exitCode: 0, stderr: '', stdout: '{"outcome":"ok","verdict":"pass"}\n' };
      }
      const copy = join(f.root, `ctx-${seen.length}.json`);
      writeFileSync(copy, raw);
      seen.push({ nodeId: context.nodeId, commit: (context.outputs['cut-branch'] ?? context.outputs['version-release'])?.commit, context: copy, command: body });
      // gate-cutover-switch routes on legacy/audit, not the generic ok outcome.
      if (context.nodeId === 'desktop-win-sign') return { exitCode: 0, stderr: '', stdout: JSON.stringify({ outcome: 'partial', signed: false }) };
      if (context.nodeId === 'gate-cutover-switch') return { exitCode: 0, stderr: '', stdout: '{"outcome":"legacy"}\n' };
      if (context.nodeId === failNode) return { exitCode: 1, stderr: '', stdout: '{"outcome":"fail"}\n' };
      return { exitCode: 0, stderr: '', stdout: '{"outcome":"ok","verdict":"pass"}\n' };
    };
    const resumeDeps = { root: state, ledgerRoot: state, repo: f.repo, runBash, macrophageInventory: () => [] };
    const { runGraph } = await import('../../src/graph-runner/runner.js');
    const first = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'),
      { input: { version: '0.2.18', previousVersion: '0.2.17', gatePodPool: 'pool', branchCut: true }, deps: { root: state, runBash } });
    expect(first.status).toBe('failed');
    const expectPersistedExecutionCount = () => {
      const persisted = JSON.parse(readFileSync(first.statePath, 'utf8')) as { executed: number; nodes: Array<{ executed?: boolean }> };
      expect(persisted.executed).toBe(persisted.nodes.filter((record) => record.executed).length);
    };
    // The resumed runner validates this persisted aggregate against executed node records, including fan-out joins.
    expect(first.executed).toBe(first.nodes.filter((record) => record.executed).length);
    expectPersistedExecutionCount();
    // The declared cloud (#35378) and Pod preparation (#36653) nodes precede the gate.
    expect(first.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff',
      'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate',
      'cloud-leave-fail', 'emergency-switch', 'gate-triage', 'traffic-failed-restore', 'failed']);
    const cut = git(f.origin, 'rev-parse', 'release/0.2.18');
    const firstCommands = ['traffic-prep', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'regression-suite',
      'prefetch', 'checklist-gate', 'cloud-approval-check', 'cloud-join', 'gate', 'cloud-leave-fail',
      'emergency-switch', 'gate-triage', 'traffic-failed-restore'];
    expect(seen.map((item) => item.nodeId)).toEqual(firstCommands);
    // traffic-prep is the entry: it runs before the cut exists, so only the later nodes carry the cut commit.
    const afterCut = seen.filter((item) => item.nodeId !== 'traffic-prep');
    expect(seen.find((item) => item.nodeId === 'traffic-prep')?.commit).toBeUndefined();
    expect(afterCut.map((item) => item.commit)).toEqual(afterCut.map(() => cut));
    const fix = f.land('fix.ts', 'export const fix = true;\n');
    const base = git(f.origin, 'rev-parse', `${cut}^`);
    cutReleaseBranch({ version: '0.2.18', base, pick: [fix], append: true, repoRoot: f.repo, log: () => {} });
    const tip = git(f.origin, 'rev-parse', 'release/0.2.18');
    git(f.repo, 'fetch', 'origin', 'release/0.2.18');
    const commandRoot = join(f.root, 'cut-command-root');
    git(f.repo, 'worktree', 'add', '--detach', commandRoot, tip);
    mkdirSync(join(commandRoot, 'node_modules'), { recursive: true });
    mkdirSync(join(commandRoot, 'apps', 'pwa', 'node_modules'), { recursive: true });
    failNode = 'export-check';
    const legacySaved = JSON.parse(readFileSync(first.statePath, 'utf8')) as { executed: number };
    legacySaved.executed--;
    writeFileSync(first.statePath, JSON.stringify(legacySaved));
    await expect(resumeReleaseRun({ runId: first.runId, from: 'gate-triage', commandRoot }, resumeDeps))
      .rejects.toThrow('resume at gate or earlier');
    seen.length = 0;
    const gateRepair = await resumeReleaseRun({ runId: first.runId, from: 'gate', commandRoot }, resumeDeps);
    expect(gateRepair.state.status).toBe('failed');
    expectPersistedExecutionCount();
    expect(seen[0]?.nodeId).toBe('gate');
    expect(seen.findIndex((item) => item.nodeId === 'gate')).toBeLessThan(seen.findIndex((item) => item.nodeId === 'export-check'));
    expect(seen.filter((item) => item.nodeId === 'gate')).toHaveLength(1);
    expect(seen.filter((item) => item.nodeId === 'export-check')).toHaveLength(1);
    seen.length = 0;
    const exportRepair = await resumeReleaseRun({ runId: first.runId, from: 'traffic-gate-passed', commandRoot }, resumeDeps);
    expect(exportRepair.state.status).toBe('failed');
    expectPersistedExecutionCount();
    expect(seen.filter((item) => item.nodeId === 'export-check')).toHaveLength(1);
    failNode = 'prepare';
    const prepareRepair = await resumeReleaseRun({ runId: first.runId, from: 'traffic-gate-passed', commandRoot }, resumeDeps);
    expect(prepareRepair.state.status).toBe('failed');
    expectPersistedExecutionCount();
    expect(seen.filter((item) => item.nodeId === 'prepare')).toHaveLength(1);
    failNode = 'known-issues';
    const knownIssuesRepair = await resumeReleaseRun({ runId: first.runId, from: 'prepare', commandRoot }, resumeDeps);
    expect(knownIssuesRepair.state.status).toBe('failed');
    expectPersistedExecutionCount();
    expect(seen.filter((item) => item.nodeId === 'known-issues')).toHaveLength(1);
    failNode = '';
    const finalStart = seen.length;
    const resumed = await resumeReleaseRun({ runId: first.runId, from: 'known-issues', commandRoot }, resumeDeps);
    // The first post-append resume refreshes the saved tip. Later node-failure resumes must see it unchanged.
    expect(resumed.tip).toMatchObject({ changed: false, from: tip, to: tip });
    expect(resumed.state.status).toBe('done');
    expectPersistedExecutionCount();
    expect(seen.slice(finalStart).map((item) => item.nodeId).slice(0, 2)).toEqual(['known-issues', 'notes-check']);
    const finalNodes = seen.slice(finalStart).map((item) => item.nodeId);
    const verifyAt = finalNodes.indexOf('verify');
    expect(verifyAt).toBeGreaterThan(finalNodes.indexOf('docs-land'));
    expect(verifyAt).toBeGreaterThan(finalNodes.indexOf('version-dev-bump'));
    expect(finalNodes.at(-1)).toBe('desktop-win-verdict');
    expect(seen.map((item) => item.nodeId)).toContain('docs');
    expect(seen.map((item) => item.nodeId)).toContain('publish');
    // The final resumed tail includes the graph's publication and verification stages.
    expect(resumed.state.path.slice(-21)).toEqual(['known-issues', 'notes-check', 'auto-approve', 'publish', 'npm-publish', 'release-published-event', 'traffic-npm-published',
      'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign', 'desktop-assets-upload', 'desktop-feed-release', 'traffic-verify-complete', 'pwa-formal-update', 'vault-note', 'release-story', 'ops-upgrade', 'release-showcase', 'desktop-win-verdict', 'done']);
    // Shadow publication on the real resume path: the three post-approval visits must dispatch three
    // distinct commands. The injected runner never publishes anything outside this temporary test universe.
    expect(seen.filter((item) => ['publish', 'npm-publish', 'docs-land'].includes(item.nodeId)).map((item) => [item.nodeId, item.command]))
      .toEqual([['publish', 'bun scripts/release-loop/publish-node.ts'],
        ['npm-publish', 'bun scripts/release-loop/npm-publish-node.ts'],
        ['docs-land', 'bun scripts/release-loop/docs-land-node.ts']]);
    const dispatches = debug.events(500).filter((entry) => entry.category === 'graph.run' && entry.event === 'command-dispatch' &&
      (entry.data as { runId?: string }).runId === first.runId);
    expect(dispatches.filter((entry) => ['publish', 'npm-publish'].includes(String((entry.data as { nodeId?: string }).nodeId)))
      .map((entry) => {
        const data = entry.data as { nodeId: string; recipe: string; argvSha256: string; pid: number | null };
        return [data.nodeId, data.recipe, data.argvSha256.length, data.pid];
      }))
      .toEqual([['publish', 'cmd:publish-command', 64, null], ['npm-publish', 'cmd:npm-publish', 64, null]]);
    expect(dispatches.some((entry) => (entry.data as { nodeId?: string }).nodeId === 'failed')).toBe(false);
    expect(new Set(seen.map((item) => item.commit))).toEqual(new Set([tip]));
    // The real gate node reads that context and measures the repaired tip.
    const gate = gateOptions(['--json'], { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: seen[0]!.context });
    expect(gate !== 'help' && gate.commit).toBe(tip);
    expect(git(f.origin, 'rev-parse', 'main')).toBe(fix);
    expect(f.versionOn('main')).toBe('0.2.18-dev.3');
  } finally { f.done(); }
});

test('RELEASE-POSTPUB: a wrongly saved post-gate binding is rejected before any resumed child starts', async () => {
  const probe = mkdtempSync(join(tmpdir(), 'release-postpub-binding-'));
  try {
    const releaseDir = join(probe, 'graphs', 'release');
    mkdirSync(releaseDir, { recursive: true });
    const graphPath = join(releaseDir, 'release-loop.yaml');
    const recipePath = join(releaseDir, 'recipes.yaml');
    const graph = readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8');
    const recipes = readFileSync(join(import.meta.dir, '../../graphs/release/recipes.yaml'), 'utf8');
    writeFileSync(graphPath, graph);
    writeFileSync(recipePath, recipes);
    for (const file of ['plugin.json', 'desktop-feed-publish.yaml', 'release-graph.schema.yaml', 'release-edge-vocabulary.yaml', 'release-gate-domain-pack.yaml'])
      copyFileSync(join(import.meta.dir, '../../graphs/release', file), join(releaseDir, file));
    let childCalls = 0;
    const runBash = async () => { childCalls++; return { exitCode: 1, stdout: '{"outcome":"fail"}\n', stderr: '' }; };
    const { runGraph } = await import('../../src/graph-runner/runner.js');
    // The CLI can hand the runner a relative graph path; this must use the same binding guard.
    const relativeGraphPath = relative(process.cwd(), graphPath);
    const first = await runGraph(relativeGraphPath, { madeByUs: true, input: { version: '0.2.28' }, deps: { root: join(probe, 'state'), runBash } });
    expect(first.status).toBe('failed');
    expect(childCalls).toBe(1);
    const resume = () => runGraph(relativeGraphPath, { madeByUs: true, resumeRunId: first.runId, fromNodeId: 'version-release', useCurrentGraph: true,
      deps: { root: join(probe, 'state'), runBash } });
    writeFileSync(recipePath, recipes.replace('bun scripts/release-loop/npm-publish-node.ts', 'bun scripts/release-loop/publish-node.ts'));
    await expect(resume()).rejects.toThrow('release node dispatch mismatch before execution: npm-publish');
    expect(childCalls).toBe(1);
    writeFileSync(recipePath, recipes);
    // Both bindings are individually valid recipes, but each belongs to a different node.
    writeFileSync(graphPath, graph.replace("node_id: verify, kind: gate, recipe: 'cmd:verify'",
      "node_id: verify, kind: gate, recipe: 'cmd:npm-publish'").replace("node_id: npm-publish, kind: git, recipe: 'cmd:npm-publish'",
      "node_id: npm-publish, kind: git, recipe: 'cmd:verify'"));
    await expect(resume()).rejects.toThrow('release node dispatch mismatch before execution: npm-publish');
    expect(childCalls).toBe(1);
    // A saved snapshot can carry a coherent checksum and still bind the wrong node command.
    // The independent node table must reject the default resume path too.
    writeFileSync(graphPath, graph);
    const badSnapshot = graph.replace("node_id: verify, kind: gate, recipe: 'cmd:verify'",
      "node_id: verify, kind: gate, recipe: 'cmd:npm-publish'");
    writeFileSync(`${first.statePath}.graph/graph.yaml`, badSnapshot);
    const saved = JSON.parse(readFileSync(first.statePath, 'utf8')) as { graphSnapshot: { graphSha: string }; sourceHash: string };
    saved.graphSnapshot.graphSha = createHash('sha256').update(badSnapshot).digest('hex');
    saved.sourceHash = createHash('sha256').update(badSnapshot).update('\0').update(recipes).digest('hex');
    writeFileSync(first.statePath, JSON.stringify(saved));
    await expect(runGraph(relativeGraphPath, { madeByUs: true, resumeRunId: first.runId, fromNodeId: 'version-release',
      deps: { root: join(probe, 'state'), runBash } })).rejects.toThrow('release node dispatch mismatch before execution: verify');
    expect(childCalls).toBe(1);
  } finally { rmSync(probe, { recursive: true, force: true }); }
});

test('RELEASE-REHEARSAL-RC: docs-land and ops-upgrade skip a prerelease; its public notes open with a pre-release label', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rc-nodes-'));
  try {
    const context = join(root, 'context.json');
    writeFileSync(context, JSON.stringify({ input: { version: '0.2.18-rc.1', previousVersion: '0.2.17' }, outputs: {} }));
    for (const node of ['docs-land-node.ts', 'ops-upgrade-node.ts']) {
      const run = spawnSync('bun', [join(import.meta.dir, node)], { cwd: root, encoding: 'utf8',
        env: { ...process.env, ELANOUS_GRAPH_CONTEXT: context, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_CONFIG_DIR: join(root, 'state') } });
      expect(run.status).toBe(0);
      expect(JSON.parse(run.stdout.trim().split('\n').at(-1)!)).toMatchObject({ outcome: 'ok', skipped: 'prerelease' });
    }
    expect(labelPrerelease('0.2.18', 'body')).toBe('body');
    expect(labelPrerelease('0.2.18-rc.1', 'body')).toStartWith('> **Pre-release** — 0.2.18-rc.1');
    expect(labelPrerelease('0.2.18-rc.1', 'body')).toContain('elanous@next');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GATE-PARTIAL resume: the graph is resumed at the run’s own saved path; --partial plans test-only changes and falls back otherwise', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-partial-'));
  addResumeRuntimeDirs(root);
  const ledger = mkdtempSync(join(tmpdir(), 'release-resume-ledger-'));
  try {
    const runFile = join(root, 'graph-runs', 'release-loop', 'r.json');
    mkdirSync(join(root, 'graph-runs', 'release-loop'), { recursive: true });
    const old = 'a'.repeat(40);
    let tip = 'b'.repeat(40);
    const write = (recorded = old) => {
      // Each case probes partial planning from a fresh synthetic run; the production cap has its own tests.
      rmSync(join(root, 'release', '0.2.18', 'resume-attempts', 'r.json'), { force: true });
      writeFileSync(runFile, JSON.stringify({ graphId: 'release-loop', runId: 'r', status: 'failed', input: { version: '0.2.18', branchCut: true },
      path: ['version-release', 'cutoff', 'gate'], graphPath: '/elsewhere/wt-release/graphs/release/release-loop.yaml',
      nodes: [{ nodeId: 'version-release', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', version: '0.2.18', commit: recorded, branch: 'release/0.2.18' }) },
        { nodeId: 'cutoff', ok: true, exit: 0, executed: true, output: '{"outcome":"ok"}' },
        { nodeId: 'gate', ok: false, exit: 1, executed: true, output: '{"outcome":"fail"}' }],
      executed: 1, dryRun: false, statePath: runFile, graphSnapshot: releaseSnapshot }));
    };
    let changed = 'scripts/audit.test.ts\n';
    const git = (args: string[]) => args[0] === 'ls-remote' ? `${tip}\trefs/heads/release/0.2.18` : args[0] === 'rev-parse' ? tip : args[0] === 'diff' ? changed : '';
    mkdirSync(join(ledger, 'release', '0.2.18'), { recursive: true });
    writeFileSync(join(ledger, 'release', '0.2.18', 'gate-failures.json'), JSON.stringify({ commit: old, failures: ['src/x.test.ts > slow'] }));
    const paths: string[] = [];
    const graph = (async (path: string) => { paths.push(path); return { status: 'done', runId: 'r' }; }) as never;
    // Each resume backs the state up under a timestamped name (exclusive) — give every call its own instant.
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 9, 7, 0, 0, tick++));
    // GATE-REUSE-BY-DIFF: the tip tree the import closure reads (git objects of the tip in production).
    const files: Record<string, string> = { 'scripts/audit.test.ts': '', 'src/x.test.ts': '', 'src/other.test.ts': '',
      'src/release-loop/gate.ts': '', 'src/release-loop/gate.test.ts': "import './gate';" };
    const closureTree = () => ({ files: Object.keys(files), read: (path: string) => files[path], preload: [] });
    write();
    const applied = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    expect(paths).toEqual(['/elsewhere/wt-release/graphs/release/release-loop.yaml']);
    expect(applied.partial).toEqual({ requested: true, applied: true, files: 2, plannedFiles: ['scripts/audit.test.ts', 'src/x.test.ts'], priorCommit: old });
    expect(JSON.parse(readFileSync(join(root, 'release', '0.2.18', 'gate-partial.json'), 'utf8'))).toMatchObject({ forCommit: tip, files: ['scripts/audit.test.ts', 'src/x.test.ts'] });
    // A code change: the tests reaching it join the plan (GATE-REUSE-BY-DIFF); src/other.test.ts is reused.
    const previousTip = tip;
    tip = 'c'.repeat(40);
    write(previousTip);
    writeFileSync(join(ledger, 'release', '0.2.18', 'gate-failures.json'), JSON.stringify({ commit: previousTip, failures: ['src/x.test.ts > slow'] }));
    changed = 'scripts/audit.test.ts\nsrc/release-loop/gate.ts\n';
    const reached = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    expect(reached.partial).toEqual({ requested: true, applied: true, files: 3,
      plannedFiles: ['scripts/audit.test.ts', 'src/release-loop/gate.test.ts', 'src/x.test.ts'], priorCommit: previousTip, closure: { reached: 2, opaque: 0 } });
    expect(JSON.parse(readFileSync(join(root, 'release', '0.2.18', 'gate-partial.json'), 'utf8'))).toMatchObject({
      forCommit: tip, priorCommit: previousTip, files: ['scripts/audit.test.ts', 'src/release-loop/gate.test.ts', 'src/x.test.ts'],
    });
    tip = previousTip;
    writeFileSync(join(ledger, 'release', '0.2.18', 'gate-failures.json'), JSON.stringify({ commit: old, failures: ['src/x.test.ts > slow'] }));
    // A non-code change (or an unreadable tip tree): fall back to a full gate — and the old plan is removed, not reused.
    write();
    changed = 'scripts/audit.test.ts\npackage.json\n';
    const fell = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    expect(fell.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('non-test change') });
    expect(() => readFileSync(join(root, 'release', '0.2.18', 'gate-partial.json'), 'utf8')).toThrow();
    write();
    changed = 'src/release-loop/gate.ts\n';
    const blindTree = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now,
      closureTree: () => { throw new Error('bad object'); } });
    expect(blindTree.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('tip tree unreadable') });
    // A failing diff: full gate with the reason — the already refreshed tip never strands the resume.
    write();
    const throwingGit = (args: string[]) => { if (args[0] === 'diff') throw new Error('bad object'); return git(args); };
    const noDiff = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, { root, ledgerRoot: ledger, git: throwingGit, isAncestor: () => true, graph, now });
    expect(noDiff.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('changed files unreadable') });
    // A corrupt prior gate record: fall back to a full gate with the reason (never an exception mid-resume).
    write();
    writeFileSync(join(ledger, 'release', '0.2.18', 'gate-failures.json'), '{broken');
    const corrupt = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    expect(corrupt.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('unreadable gate record') });
    writeFileSync(join(ledger, 'release', '0.2.18', 'gate-failures.json'), JSON.stringify({ commit: old, failures: ['src/x.test.ts > slow'] }));
    // Without --partial: no plan, full gate — and a plan left from before is removed even when resuming at another node.
    write();
    changed = 'scripts/audit.test.ts\n';
    await resumeReleaseRun({ runId: 'r', from: 'gate', partial: true }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    write();
    const full = await resumeReleaseRun({ runId: 'r', from: 'cutoff' }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    expect(full.partial).toEqual({ requested: false });
    expect(() => readFileSync(join(root, 'release', '0.2.18', 'gate-partial.json'), 'utf8')).toThrow();
    // GATE-REUSE-BY-DIFF: `--from gate` on a moved tip plans by default; `--no-partial` (partial: false) is a full gate.
    write();
    changed = 'src/release-loop/gate.ts\n';
    const auto = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    expect(auto.partial).toEqual({ requested: true, applied: true, files: 2,
      plannedFiles: ['src/release-loop/gate.test.ts', 'src/x.test.ts'], priorCommit: old, auto: true, closure: { reached: 1, opaque: 0 } });
    expect(JSON.parse(readFileSync(join(root, 'release', '0.2.18', 'gate-partial.json'), 'utf8')).files).toEqual(['src/release-loop/gate.test.ts', 'src/x.test.ts']);
    write();
    const optOut = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: false }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    expect(optOut.partial).toEqual({ requested: false });
    expect(() => readFileSync(join(root, 'release', '0.2.18', 'gate-partial.json'), 'utf8')).toThrow();
    // The default falls back with its reason (never an exception), e.g. when no complete prior gate record exists.
    write();
    rmSync(join(ledger, 'release', '0.2.18', 'gate-failures.json'));
    const noRecord = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, ledgerRoot: ledger, git, isAncestor: () => true, graph, now, closureTree });
    expect(noRecord.partial).toMatchObject({ requested: true, applied: false, auto: true, reason: expect.stringContaining('no complete gate record') });
    expect(() => readFileSync(join(root, 'release', '0.2.18', 'gate-partial.json'), 'utf8')).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(ledger, { recursive: true, force: true }); }
});
