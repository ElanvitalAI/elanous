import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main as versionNode, queueDevBumpOnTrain } from '../../../../scripts/release-loop/version-node.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function run(ctx: SimWorldScenarioContext, differs: boolean) {
  const root = ctx.universeRoot;
  const repo = join(root, 'repo'); const bin = join(root, 'bin'); const remote = join(root, 'origin.git');
  mkdirSync(repo, { recursive: true }); mkdirSync(bin, { recursive: true });
  const savedPath = process.env.PATH; const savedQueue = process.env.RELEASE_DEV_BUMP_QUEUE;
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Simulation', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Simulation', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q', '--bare', remote); git('init', '-q', '-b', 'bump'); git('remote', 'add', 'origin', remote);
    git('commit', '-q', '--allow-empty', '-m', 'base'); git('push', '-q', 'origin', 'HEAD:refs/heads/bump');
    if (differs) git('commit', '-q', '--allow-empty', '-m', 'next');
    const queue = join(root, 'queue'); const calls = join(root, 'calls'); writeFileSync(queue, ''); writeFileSync(calls, '');
    writeFileSync(join(bin, 'bun'), `#!/bin/sh\necho push >> ${JSON.stringify(calls)}\necho ETIMEDOUT >&2\nexit 1\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho pr >> ${JSON.stringify(calls)}\necho https://example.invalid/pull/17\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${savedPath}`; process.env.RELEASE_DEV_BUMP_QUEUE = queue;
    const head = git('rev-parse', 'HEAD'); const remoteTip = git('ls-remote', 'origin', 'refs/heads/bump').split(/\s+/)[0];
    const output = queueDevBumpOnTrain(repo, 'bump', 'next-dev', null, 'hold failed');
    const actions = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean);
    const queued = readFileSync(queue, 'utf8');
    ctx.recorder.event('release.dev-bump', { head, remoteTip, pushBoundary: 'ETIMEDOUT', output, actions, queued });
    const ok = differs
      ? head !== remoteTip && output === null && actions.join(',') === 'push' && queued === ''
      : head === remoteTip && output?.pr === 17 && output.pushed === 'skipped-remote-has-head' && actions.join(',') === 'pr' && queued === '17|p0 · release dev-bump next-dev\n';
    return ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify({ head, remoteTip, output, actions, queued }) };
  } finally {
    if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
    if (savedQueue === undefined) delete process.env.RELEASE_DEV_BUMP_QUEUE; else process.env.RELEASE_DEV_BUMP_QUEUE = savedQueue;
  }
}

async function runTimeoutEvent(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot;
  const repo = join(root, 'repo'); const bin = join(root, 'bin'); const remote = join(root, 'origin.git');
  mkdirSync(repo, { recursive: true }); mkdirSync(bin, { recursive: true });
  const saved = { ...process.env };
  Object.assign(process.env, {
    PATH: `${bin}:${saved.PATH}`, TMPDIR: root, VERSION_NODE_TEST_ROOT: root,
    RELEASE_DEV_BUMP_QUEUE: join(root, 'queue'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Simulation', GIT_AUTHOR_EMAIL: 'sim@example.invalid',
    GIT_COMMITTER_NAME: 'Simulation', GIT_COMMITTER_EMAIL: 'sim@example.invalid',
  });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q', '--bare', '--initial-branch=main', remote);
    git('init', '-q', '--initial-branch=main'); git('remote', 'add', 'origin', remote);
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.4-dev.0' }, null, 2) + '\n');
    writeFileSync(join(repo, 'bun.lock'), '{"workspaces":{"":{"name":"elanous","version":"0.4.4-dev.0","dependencies":{}}}}\n');
    git('add', '.'); git('commit', '-q', '-m', 'cut'); git('push', '-q', 'origin', 'main');
    const cut = git('rev-parse', 'HEAD');
    const calls = join(root, 'calls'); const queue = join(root, 'queue');
    writeFileSync(calls, ''); writeFileSync(queue, '');
    writeFileSync(join(bin, 'bun'), `#!/bin/sh\nif [ "$1" = install ]; then exit 0; fi\nif [ "$2" = pr ] && [ "$3" = land ]; then\n  git add -A && git commit -q -m bump && git push -q origin HEAD:refs/heads/$(git branch --show-current) || exit 2\n  echo ETIMEDOUT >&2; exit 1\nfi\necho retry >> ${JSON.stringify(calls)}\necho ETIMEDOUT >&2; exit 1\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho pr >> ${JSON.stringify(calls)}\necho https://example.invalid/pull/17\n`, { mode: 0o755 });
    const event = { version: '0.4.4', cut, push: 'ETIMEDOUT' };
    const output = versionNode(['dev-bump', '--version', event.version, '--cut', event.cut], repo);
    const actions = readFileSync(calls, 'utf8'); const queued = readFileSync(queue, 'utf8');
    ctx.recorder.event('release.dev-bump.timeout', { event, output, actions, queued });
    const ok = output.outcome === 'ok' && output.pr === 17 && output.pushed === 'skipped-remote-has-head'
      && actions === 'pr\n' && queued === '17|p0 · release dev-bump 0.4.5-dev.0\n';
    return ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify({ output, actions, queued }) };
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DEVBUMP-PUSH-TIMEOUT-EVENT', title: 'Dev bump timeout reaches the train through the version node', run: runTimeoutEvent },
  { id: 'DEVBUMP-REMOTE-HAS-HEAD', title: 'Remote HEAD already contains the dev bump', run: ctx => run(ctx, false) },
  { id: 'DEVBUMP-REMOTE-DIFFERS', title: 'A failed push to a different remote does not create a PR', run: ctx => run(ctx, true) },
];
