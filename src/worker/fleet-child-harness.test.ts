// The capsule's salvage lists only its own commits — even when the repo's remote-tracking refs are stale (22:20 measure:
// `rev-list HEAD --not --remotes` patched 6~7 default-branch commits as the capsule's). Real git in a temp repo.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { loadWorkerFleetPolicy } from './fleet.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, processTreeRssBytes, realChildHarnessHost } from './fleet-child-harness.js';
import type { FleetDriverPolicy } from './fleet.js';

test('process tree RSS includes descendants, excludes siblings and preserves missing root', () => {
  const snapshot = '  30 20 300\n 10 1 100\n 20 10 200\n 40 1 400\n';
  expect(processTreeRssBytes(10, snapshot)).toBe(600 * 1024);
  expect(processTreeRssBytes(99, snapshot)).toBeNull();
});

test('graph result exposes its verified output PR, not a reference in detail', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-output-pr-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: { graph: ['sh', '-c', `echo '{"stage":"pr-opened","ok":true,"prNumber":42,"prUrl":"https://github.com/o/r/pull/42","detail":"reference https://github.com/o/r/pull/99"}'`, '{goal_file}'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: (ref) => ref === '42' }, {
      engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md', doneArtifact: { graph: { 'pr-opened': 'pr' }, agent: null, runtime: {} }, deliverableRuntime: {} },
      graphTerminals: { 'pr-opened': 'done' }, graphNodeKinds: {}, salvagePushPolicy: null,
    });
    const s = await d.spawn({ goal: 'change', owner: 'test', params: { repo } }, policy, () => {});
    await d.cleanup!(s.ref, policy);
    expect((await d.collect(s.ref, policy, 'done')).result).toMatchObject({ ok: true, outputPr: `${repo}#42` });
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

test('graph child receives the policy verify_how in its goal file', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'child-brief-'));
  let goal = '';
  const base = loadWorkerFleetPolicy();
  const policy = { ...base, brief: { verifyHow: 'custom child verify' } };
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
      start: (argv) => {
        goal = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    await driver.spawn({ goal: 'fix it', owner: 'test', params: { repo } }, policy.drivers['child-harness']!, () => {}, policy);
    expect(goal).toContain(policy.brief.verifyHow);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('stale remotes: salvage patches = the capsule commits only (2), not the default-branch commits after the stale ref', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-salvage-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'remote-known');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); // the remote ref stops here (stale)
    for (let i = 1; i <= 6; i++) git(repo, 'commit', '-q', '--allow-empty', '-m', `main-newer-${i}`);
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh',
      runtimes: { sh: ['sh', '-c', 'git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine-1 && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine-2 && echo "{goal}" && echo CHILD_HARNESS_END done https://github.com/o/r/pull/42002'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true }); // done names its PR (CHILD-HARNESS-DONE-NEEDS-ARTIFACT)
    const s = await d.spawn({ goal: 'two-commits https://github.com/o/r/pull/42002', owner: 'test', params: { repo } }, policy, () => {});
    const c = await d.cleanup!(s.ref, policy);
    const patches = c.salvaged.filter((f) => f.endsWith('.patch'));
    expect(patches.length).toBe(2);
    expect(c.removed.length).toBe(1);
    expect(existsSync(join(repo, '.worktrees', 'capsule', s.ref))).toBe(false);
    expect(readdirSync(join(repo, '.worktrees', 'capsule-salvage', s.ref)).filter((f) => f.endsWith('.patch')).length).toBe(2);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
