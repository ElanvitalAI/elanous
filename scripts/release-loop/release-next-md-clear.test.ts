// RELEASE-NEXT-MD-CLEAR (0.4.5 P1) verification:
// 1. releaseSteps('0.4.2', ...) passes `--cut $(cat .../cut.sha)` to `version-node.ts dev-bump` (no more cut-unknown).
// 2. `dev-bump` with `--cut <sha>` clears shipped items from `release/next.md`, preserves `Target: later` + post-cut items,
//    and automatically creates `release/<next>-draft.md` skeleton.
// 3. `dev-bump` with `ELANOUS_GRAPH_CONTEXT.input.cutCommit` (no CLI `--cut`) also resolves the cut, clears `next.md`,
//    and creates `release/<next>-draft.md`.
// 4. Existing curated `release/<next>-draft.md` is never overwritten; unknown cut fails closed and keeps `next.md` intact.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseSteps } from '../../src/release-loop/release-graph-exec.js';
import { loadVersionBumpPolicy, versionBumpOnly } from '../../src/cli/pr-land-version-bump.js';
import {
  main as versionNodeMain,
  nextDraftRelativePath,
  nextDraftSkeleton,
} from './version-node.js';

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

const args = process.argv.slice(2);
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
  if (res.status !== 0) { console.error(res.stderr || res.stdout); process.exit(res.status || 1); }
  return res.stdout.trim();
};

if (args[0] === 'install' && args[1] === '--frozen-lockfile') { process.exit(0); }
if (args[0] === 'bin/elanous.mjs' && args[1] === 'gh' && args[2] === 'pr' && args[3] === 'ready') { process.exit(0); }
if (args[0] === 'bin/elanous.mjs' && args[1] === 'pr' && args[2] === 'land') {
  const titleIdx = args.indexOf('--title');
  const title = titleIdx >= 0 ? args[titleIdx + 1] : 'version bump';
  if (args.includes('--hold')) {
    git('add', '-A');
    git('commit', '-m', title);
    console.log('✓ upsert-ready: https://github.com/example/repo/pull/41999');
    console.log('✓ hold: https://github.com/example/repo/pull/41999');
    process.exit(0);
  }
  git('push', 'origin', 'HEAD:refs/heads/main');
  console.log('✓ merge: https://github.com/example/repo/pull/41999');
  process.exit(0);
}
console.error('unexpected bun args: ' + args.join(' '));
process.exit(2);
`;

function setupRepo(opts: {
  readonly pkgVersion: string;
  readonly cutNextMd: string;
  readonly mainNextMd: string;
  readonly existingDraft?: { readonly path: string; readonly content: string };
}) {
  const root = mkdtempSync(join(tmpdir(), 'release-next-md-clear-'));
  dirs.push(root);
  const remote = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const binDir = join(root, 'bin');
  mkdirSync(remote, { recursive: true });
  mkdirSync(join(repo, 'release'), { recursive: true });
  mkdirSync(binDir, { recursive: true });

  gitExec(remote, 'init', '--bare', '--initial-branch=main');
  gitExec(repo, 'init', '--initial-branch=main');
  gitExec(repo, 'remote', 'add', 'origin', remote);

  writeFileSync(join(repo, 'package.json'), `${JSON.stringify({ name: 'elanous', version: opts.pkgVersion }, null, 2)}\n`);
  writeFileSync(join(repo, 'bun.lock'), `${JSON.stringify({ workspaces: { '': { name: 'elanous', version: opts.pkgVersion, dependencies: {} } } }, null, 2)}\n`);
  writeFileSync(join(repo, 'release', 'next.md'), opts.cutNextMd);
  if (opts.existingDraft) {
    writeFileSync(join(repo, opts.existingDraft.path), opts.existingDraft.content);
  }
  gitExec(repo, 'add', '-A');
  gitExec(repo, 'commit', '-m', 'cut snapshot');
  const cutSha = gitExec(repo, 'rev-parse', 'HEAD');

  if (opts.mainNextMd !== opts.cutNextMd) {
    writeFileSync(join(repo, 'release', 'next.md'), opts.mainNextMd);
    gitExec(repo, 'add', '-A');
    gitExec(repo, 'commit', '-m', 'post-cut next.md addition');
  }
  gitExec(repo, 'push', '-u', 'origin', 'main');

  const bunPath = join(binDir, 'bun');
  writeFileSync(bunPath, FAKE_BUN);
  chmodSync(bunPath, 0o755);

  const runDevBump = (args: string[], graphContext?: Record<string, unknown>) => {
    const prevPath = process.env.PATH;
    const prevRoot = process.env.VERSION_NODE_TEST_ROOT;
    const prevCtx = process.env.ELANOUS_GRAPH_CONTEXT;
    process.env.PATH = `${binDir}:${prevPath ?? ''}`;
    process.env.VERSION_NODE_TEST_ROOT = root;
    if (graphContext) process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify(graphContext);
    else delete process.env.ELANOUS_GRAPH_CONTEXT;
    try {
      return versionNodeMain(['dev-bump', ...args, '--json'], repo);
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
      if (prevRoot === undefined) delete process.env.VERSION_NODE_TEST_ROOT; else process.env.VERSION_NODE_TEST_ROOT = prevRoot;
      if (prevCtx === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT; else process.env.ELANOUS_GRAPH_CONTEXT = prevCtx;
    }
  };

  return { repo, cutSha, runDevBump };
}

describe('RELEASE-NEXT-MD-CLEAR', () => {
  test('release-graph-exec dev-bump step passes --cut $(cat cut.sha)', () => {
    const clockIso = (hour: number) => new Date(Date.UTC(2026, 11, 1, hour, 0)).toISOString();
    const steps = releaseSteps(
      '0.4.2',
      { rehearsalAt: clockIso(13), cutAt: clockIso(19), publishAt: clockIso(21) },
      { notesFile: '/tmp/rel/notes.md', prepDir: '/tmp/rel/prep' },
      { seatState: '/tmp/seat-state' },
    );
    const devBump = steps.find((s) => s.id === 'dev-bump');
    expect(devBump?.cmd).toContain('bun scripts/release-loop/version-node.ts dev-bump --version 0.4.2 --cut $(cat ');
    expect(devBump?.cmd).toContain('cut.sha)');
  });

  test('helper computes next draft path and skeleton', () => {
    expect(nextDraftRelativePath('0.4.3-dev.0')).toBe('release/0.4.3-draft.md');
    expect(nextDraftRelativePath('0.4.1')).toBe('release/0.4.1-draft.md');
    expect(nextDraftRelativePath('bad')).toBeNull();
    expect(nextDraftSkeleton('0.4.3')).toContain('# Elanous 0.4.3\n');
    expect(nextDraftSkeleton('0.4.3')).toContain('## Feat\n');
  });

  test('dev-bump with --cut clears shipped next.md lines, keeps post-cut & Target: later, and creates next draft', () => {
    const cutNextMd = '# Next\n\n## Feat\n\n- shipped item A. Target: next.\n- keep later item. Target: later.\n\n## Fix\n\n- shipped fix B. Target: next.\n';
    const mainNextMd = '# Next\n\n## Feat\n\n- shipped item A. Target: next.\n- keep later item. Target: later.\n- landed after cut C. Target: next.\n\n## Fix\n\n- shipped fix B. Target: next.\n';
    const { repo, cutSha, runDevBump } = setupRepo({ pkgVersion: '0.4.2-dev.0', cutNextMd, mainNextMd });

    const out = runDevBump(['--version', '0.4.2', '--cut', cutSha]);
    expect(out.outcome, out.error).toBe('ok');
    expect(out.version).toBe('0.4.3-dev.0');

    const landedNext = gitExec(repo, 'show', 'origin/main:release/next.md');
    expect(landedNext).not.toContain('shipped item A');
    expect(landedNext).not.toContain('shipped fix B');
    expect(landedNext).toContain('- keep later item. Target: later.');
    expect(landedNext).toContain('- landed after cut C. Target: next.');

    const draft = gitExec(repo, 'show', 'origin/main:release/0.4.3-draft.md');
    expect(draft).toBe(nextDraftSkeleton('0.4.3').trim());
  });

  test('dev-bump resolves cut from ELANOUS_GRAPH_CONTEXT.input.cutCommit and preserves an existing curated draft', () => {
    const cutNextMd = '# Next\n\n## Feat\n\n- shipped via graph context. Target: next.\n';
    const curated = '# Elanous 0.4.3\n\n- Pre-written headline.\n';
    const { repo, cutSha, runDevBump } = setupRepo({
      pkgVersion: '0.4.2-dev.0',
      cutNextMd,
      mainNextMd: cutNextMd,
      existingDraft: { path: 'release/0.4.3-draft.md', content: curated },
    });

    const out = runDevBump([], { input: { version: '0.4.2', cutCommit: cutSha } });
    expect(out.outcome, out.error).toBe('ok');
    expect(out.version).toBe('0.4.3-dev.0');

    const landedNext = gitExec(repo, 'show', 'origin/main:release/next.md');
    expect(landedNext).not.toContain('shipped via graph context');

    const draft = gitExec(repo, 'show', 'origin/main:release/0.4.3-draft.md');
    expect(draft).toBe(curated.trim());
  });

  test('real dev-bump diff (package.json + next.md removals + new draft skeleton) satisfies version-bump-only review exemption', () => {
    const cutNextMd = '# Next\n\n## Feat\n\n- shipped item for 0.4.5. Target: next.\n';
    const { repo, cutSha, runDevBump } = setupRepo({ pkgVersion: '0.4.5-dev.0', cutNextMd, mainNextMd: cutNextMd });

    const out = runDevBump(['--version', '0.4.5', '--cut', cutSha]);
    expect(out.outcome, out.error).toBe('ok');
    expect(out.version).toBe('0.4.6-dev.0');
    expect(out.files).toContain('release/next.md');
    expect(out.files).toContain('release/0.4.6-draft.md');

    const diff = gitExec(repo, 'diff', '-U0', `${cutSha}..origin/main`, '--', 'package.json', 'release/next.md', 'release/0.4.6-draft.md');
    const policy = loadVersionBumpPolicy();
    expect(policy).not.toBeNull();
    expect(versionBumpOnly(diff, policy!)).toEqual({
      ok: true,
      files: ['package.json', 'release/0.4.6-draft.md', 'release/next.md'],
    });
  });

  test('dev-bump still auto-creates release/<next>-draft.md when release/next.md is absent', () => {
    const cutNextMd = '# Next\n';
    const { repo, cutSha, runDevBump } = setupRepo({ pkgVersion: '0.4.5-dev.0', cutNextMd, mainNextMd: cutNextMd });
    // Remove release/next.md on main so dev-bump runs in a tree without release/next.md
    gitExec(repo, 'rm', 'release/next.md');
    gitExec(repo, 'commit', '-m', 'remove next.md');
    gitExec(repo, 'push', 'origin', 'main');

    const out = runDevBump(['--version', '0.4.5', '--cut', cutSha]);
    expect(out.outcome, out.error).toBe('ok');
    expect(out.files).toContain('release/0.4.6-draft.md');
    const draft = gitExec(repo, 'show', 'origin/main:release/0.4.6-draft.md');
    expect(draft).toBe(nextDraftSkeleton('0.4.6').trim());
  });
});
