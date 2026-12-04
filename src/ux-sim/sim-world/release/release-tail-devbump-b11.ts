// RELEASE-TAIL-DEVBUMP-B11: exercise the real version node with local git and a fake landing device.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main as versionNode } from '../../../../scripts/release-loop/version-node.js';
import type { SimWorldScenario } from '../types.js';

const fakeBun = `#!/usr/bin/env node
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const args = process.argv.slice(2);
function git(...args) {
  const r = spawnSync('git', args, {encoding:'utf8', env:process.env});
  if (r.status !== 0) { console.error(r.stderr); process.exit(2); }
  return r.stdout.trim();
}
if (args[0] === 'install') {
  fs.writeFileSync('release/0.4.4-draft.md', 'untracked cut draft sentinel\\n');
  process.exit(0);
}
if (args[0] === 'bin/elanous.mjs' && args[1] === 'gh') process.exit(0);
if (args[0] === 'bin/elanous.mjs' && args[1] === 'pr' && args[2] === 'land') {
  if (args.includes('--hold')) {
    git('add', '-A'); git('commit', '-m', 'version: 0.4.5-dev.0');
    console.log('✓ upsert-ready: https://github.com/example/repo/pull/1');
    console.log('✓ hold: https://github.com/example/repo/pull/1');
  } else {
    git('push', 'origin', 'HEAD:refs/heads/main');
    console.log('✓ merge: https://github.com/example/repo/pull/1');
  }
  process.exit(0);
}
console.error('unexpected fake bun invocation: ' + args.join(' ')); process.exit(2);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-TAIL-DEVBUMP-B11',
  title: 'Dev-bump handles empty B11 without committing an untracked draft',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    const remote = join(root, 'origin.git');
    const bin = join(root, 'bin');
    mkdirSync(join(repo, 'release'), { recursive: true });
    mkdirSync(remote, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const saved = { ...process.env };
    Object.assign(process.env, {
      VERSION_NODE_TEST_ROOT: root, TMPDIR: root, PATH: `${bin}:${saved.PATH}`,
      GIT_AUTHOR_NAME: 'Sim Bot', GIT_AUTHOR_EMAIL: 'sim@example.test',
      GIT_COMMITTER_NAME: 'Sim Bot', GIT_COMMITTER_EMAIL: 'sim@example.test',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    });
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: process.env });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    try {
      git(remote, 'init', '--bare', '--initial-branch=main');
      git(repo, 'init', '--initial-branch=main');
      git(repo, 'remote', 'add', 'origin', remote);
      writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.4-dev.0' }, null, 2) + '\n');
      writeFileSync(join(repo, 'bun.lock'), JSON.stringify({ workspaces: { '': { name: 'elanous', version: '0.4.4-dev.0', dependencies: {} } } }, null, 2) + '\n');
      writeFileSync(join(repo, 'release/next.md'), '# Next\n\n## 알려진 문제\n\n## Features\n\n- shipped\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-m', 'cut');
      const cut = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'push', '-u', 'origin', 'main');
      writeFileSync(join(bin, 'bun'), fakeBun);
      chmodSync(join(bin, 'bun'), 0o755);
      ctx.recorder.step('dev-bump');
      const output = versionNode(['dev-bump', '--version', '0.4.4', '--cut', cut], repo);
      const rc = output.outcome === 'ok' ? 0 : 1;
      const commits = git(repo, 'rev-list', '--count', `${cut}..origin/main`);
      const files = commits === '0' ? [] : git(repo, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'origin/main').split('\n');
      const next = commits === '0' ? '' : git(repo, 'show', 'origin/main:release/next.md');
      const version = JSON.parse(git(repo, 'show', 'origin/main:package.json')).version as string;
      const worktreeStatus = output.worktree ? git(output.worktree, 'status', '--porcelain=v1', '--untracked-files=all') : '';
      ctx.recorder.event('dev-bump.execution', { command: 'scripts/release-loop/version-node.ts dev-bump', input: 'empty B11 and untracked release/0.4.4-draft.md', rc, output, worktreeStatus });
      ctx.recorder.event('dev-bump.commit-files', { commits, files, version, next });
      ctx.recorder.event('external-evidence', { requirement: 'cloud rehearsal dev-bump rc=0', status: 'not measured by simulation' });
      const checks: Array<[boolean, string]> = [
        [rc === 0, 'dev-bump rejects an untracked cut draft instead of excluding it'],
        [commits === '1', 'expected one dev-bump commit'],
        [version === '0.4.5-dev.0', 'expected next dev version 0.4.5-dev.0'],
        [!files.includes('release/0.4.4-draft.md'), 'cut draft was committed'],
        [!next.includes('## 알려진 문제'), 'empty B11 section remains'],
      ];
      const failed = checks.find(([ok]) => !ok);
      return failed ? { ok: false, reason: failed[1], diff: `${failed[1]}: rc=${rc}, commits=${commits}, files=${JSON.stringify(files)}, error=${output.error ?? ''}` } : { ok: true };
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  },
}];
