import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { createRun, markDone, releaseSteps, rehearsalSteps, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const version = '0.4.13';
const previous = '0.4.12';
const clock = { rehearsalAt: '2026-12-02T16:30:00Z', cutAt: '2026-12-02T18:00:00Z', publishAt: '2026-12-02T20:00:00Z' };

export function graphCutScene(root: string, current: string, published: boolean, rehearsal: boolean) {
  const remote = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const env = {
    NODE_ENV: 'test' as const,
    PATH: `${bin}:${process.env.PATH}`, HOME: root, TMPDIR: root, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C',
    ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', VERSION_NODE_TEST_ROOT: root,
    SIM_BUN: process.execPath,
    SIM_VERSION_NODE: fileURLToPath(new URL('../../../../scripts/release-loop/version-node.ts', import.meta.url)),
  };
  function run(command: string, args: string[], cwd = root) {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}${result.stdout}${result.error ?? ''}`);
    return result.stdout.trim();
  }
  // Keep real Git and the version-node entry point. The forge boundary lands onto the fixture's bare origin.
  writeFileSync(join(bin, 'bun'), `#!/bin/sh
case "$1" in
  install) test -z "$SIM_FAIL_INSTALL" ;;
  scripts/ci-public-export-import-gate.ts) exit 0 ;;
  scripts/release-loop/version-node.ts) shift; exec "$SIM_BUN" "$SIM_VERSION_NODE" "$@" ;;
  bin/elanous.mjs)
    case " $* " in
      *--hold*) git add -A && git commit -qm 'fixture dev bump' && printf '✓ upsert-ready: https://example.invalid/test/repo/pull/1\\n✓ hold: test\\n' ;;
      *' gh pr ready '*) exit 0 ;;
      *--expected-head*) git push -q origin HEAD:main && printf '✓ merge: #1\\n' ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  run('git', ['init', '--bare', '-q', remote]);
  run('git', ['init', '-q', '-b', 'main', repo]);
  const git = (...args: string[]) => run('git', args, repo);
  git('config', 'user.name', 'Release simulation');
  git('config', 'user.email', 'release-sim@example.invalid');
  git('remote', 'add', 'origin', remote);
  const save = (path: string, value: object) => writeFileSync(join(repo, path), JSON.stringify(value, null, 2) + '\n');
  mkdirSync(join(repo, 'integrations/acp-registry/elanous'), { recursive: true });
  save('package.json', { name: 'elanous', version: current, devDependencies: { 'fixture': '7.0.0-dev.20260707.2' } });
  save('server.json', { version: current, packages: [{ version: current }] });
  save('integrations/acp-registry/elanous/agent.json', { version: current, distribution: { npx: { package: `elanous@${current}` } } });
  save('bun.lock', { workspaces: { '': { name: 'elanous', version: current, devDependencies: {} } } });
  git('add', '.');
  git('commit', '-qm', 'seed main');
  git('push', '-qu', 'origin', 'main');
  const base = git('rev-parse', 'HEAD');
  if (published) {
    git('tag', `v${previous}`);
    git('push', '-q', 'origin', `v${previous}`);
  }
  const legacy = `refs/heads/rehearsal/${version}-`;
  const other = `refs/heads/rehearsal/${version}-reference`;
  if (rehearsal) git('push', '-q', 'origin', `HEAD:${legacy}`, `HEAD:${other}`);
  const home = join(root, 'run');
  const files = { notesFile: join(home, 'notes.md'), prepDir: join(home, 'prep') };
  const options = { repo, instanceRoot: root, railHqHost: null, pregateHosts: [] };
  const steps = (rehearsal ? rehearsalSteps : releaseSteps)(version, clock, files, options);
  const cutCommand = steps.find(step => step.id === 'cut')!.cmd!;
  let prepFailureRetryable = false;
  if (!rehearsal) {
    const failure = spawnSync('sh', ['-c', cutCommand], { cwd: root, env: { ...env, SIM_FAIL_INSTALL: '1' } });
    prepFailureRetryable = failure.status === 1 && git('worktree', 'list', '--porcelain').split('worktree ').length === 2
      && !existsSync(join(home, 'cut.sha'));
  }
  run('sh', ['-c', cutCommand]);
  const cut = readFileSync(join(home, 'cut.sha'), 'utf8').trim();
  let emptyReceiptRefused = false;
  if (rehearsal) {
    const push = steps.find(step => step.id === 'cut-push')!.cmd!;
    const receipt = join(home, 'cut.sha');
    writeFileSync(receipt, '');
    emptyReceiptRefused = spawnSync('sh', ['-c', push], { cwd: root, env }).status === 1;
    writeFileSync(receipt, cut + '\n');
    run('sh', ['-c', push]);
  }
  const main = git('rev-parse', 'origin/main');
  const remoteRef = (ref: string) => git('ls-remote', '--heads', 'origin', ref).split(/\s/)[0];
  const pkgAt = (ref: string) => JSON.parse(git('show', `${ref}:package.json`));
  return {
    mainVersion: pkgAt(main).version, mainUnchanged: main === base, cutVersion: pkgAt(cut).version,
    cutFromMain: git('rev-parse', `${cut}^`) === main, dependency: pkgAt(cut).devDependencies.fixture,
    prepFailureRetryable, emptyReceiptRefused, legacyPresent: !!remoteRef(legacy), otherPreserved: remoteRef(other) === base,
    rehearsalPublished: remoteRef(`refs/heads/rehearsal/${version}-${cut.slice(0, 12)}`) === cut,
    releasePublished: !!remoteRef(`refs/heads/release/${version}`),
  };
}

async function devBumpIncident(root: string) {
  const now = new Date(clock.cutAt);
  const options = { repo: root, instanceRoot: root, railHqHost: null, pregateHosts: [] };
  createRun(root, { version, clock, quick: true, prepDir: join(root, 'prep') }, now, options);
  markDone(root, version, 'cut', 'REL', 'fixture cut', now, options);
  markDone(root, version, 'cut-push', 'REL', 'fixture push', now, options);
  const pages: string[] = [];
  const deps: ExecDeps = {
    stateRoot: root, now: () => now, mode: () => 'live', planOptions: options,
    probes: { ...defaultConditionProbes(), readJson: () => null }, detect: async () => null,
    start(step, _cmd, logPath, rcPath) {
      if (step.id === 'dev-bump') writeFileSync(logPath, 'fatal: release worktree is missing\n');
      writeFileSync(rcPath, step.id === 'dev-bump' ? '1\n' : '0\n');
      return 1;
    },
    alive: () => false,
    post(to, _kind, body) { if (body.includes('dev-bump exited 1')) pages.push(to); return to; },
  };
  await tickRelease(version, deps);
  const result = await tickRelease(version, deps);
  return {
    stopped: result.hardStop?.step === 'dev-bump' && !result.done,
    incident: result.events.some(row => row.kind === 'hard-stop' && row.step === 'dev-bump'),
    pages,
  };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RELEASE-CUT-USE-DEVBUMP-HEALER',
  title: 'Heal a published predecessor before cutting and remove a malformed rehearsal ref',
  async run(ctx) {
    const stranded = graphCutScene(join(ctx.universeRoot, 'stranded'), `${previous}-dev.0`, true, true);
    const current = graphCutScene(join(ctx.universeRoot, 'current'), `${version}-dev.0`, false, false);
    const unpublished = graphCutScene(join(ctx.universeRoot, 'unpublished'), `${previous}-dev.0`, false, false);
    const failure = await devBumpIncident(join(ctx.universeRoot, 'failure'));
    const cutOk = ({ cutVersion, cutFromMain, dependency, releasePublished }: typeof current) =>
      cutVersion === version && cutFromMain && dependency === '7.0.0-dev.20260707.2' && !releasePublished;
    const ok = cutOk(stranded) && stranded.mainVersion === `${version}-dev.0` && !stranded.mainUnchanged
      && stranded.emptyReceiptRefused && stranded.rehearsalPublished && !stranded.legacyPresent && stranded.otherPreserved
      && cutOk(current) && current.mainUnchanged && current.prepFailureRetryable
      && cutOk(unpublished) && unpublished.mainUnchanged && unpublished.prepFailureRetryable
      && failure.stopped && failure.incident && failure.pages.join(',') === 'REL,OP';
    const observed = { stranded, current, unpublished, failure };
    ctx.recorder.event('release-graph-cut', observed);
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}, {
  id: 'GOAL-LAND-REPAIR-45727-PROOF',
  title: 'Cut 0.4.13 from main after healing its stranded dev bump',
  async run(ctx) {
    const observed = graphCutScene(join(ctx.universeRoot, 'release'), '0.4.12-dev.0', true, false);
    const ok = observed.mainVersion === '0.4.13-dev.0' && !observed.mainUnchanged
      && observed.cutVersion === '0.4.13' && observed.cutFromMain && observed.prepFailureRetryable
      && observed.dependency === '7.0.0-dev.20260707.2' && !observed.releasePublished;
    ctx.recorder.event('release-graph-cut', observed);
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
