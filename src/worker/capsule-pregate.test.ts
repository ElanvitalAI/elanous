// CHILD-HARNESS-PREGATE-FROM-HOST — a capsule gates its own PR on its own host: self-host → local pregate (no ssh) ·
// other host → not this rule · non-git cwd → clear refusal · PASS → ready · FAIL → stays draft. Expectations are literals.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  capsulePregateAfterDone, capsuleSelfHost, loadCapsulePregatePolicy, parseCapsulePregatePolicy, planCapsulePregate, pregateStatus, runCapsulePregate,
  type CapsulePregatePolicy, type CapsulePregatePorts,
} from './capsule-pregate.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from './fleet-child-harness.js';
import { loadChildHarnessContinueSettings } from './child-harness-continue.js';

// CHILD-HARNESS-DONE-NEEDS-ARTIFACT (#42367): a «done» names its PR and the PR exists — this host answers «exists» (no gh in a test)
const HOST = { ...realChildHarnessHost, prExists: () => true };
import { workerFleetPolicyPath, type FleetDriverPolicy } from './fleet.js';

const POLICY: CapsulePregatePolicy = {
  // 출처: #42368 — literal copy of graphs/policies/pregate-host-spread.yaml capsule_self_host (the loader test compares)
  enabled: true, hostEnv: ['PREGATE_SELF_HOST', 'ELANOUS_HOST'], skipOnHq: true, args: ['--light'], timeoutMin: 40,
  readyStatuses: ['LIGHT_PASS_NOT_FULL_GATE', 'GATES_PASS_REVIEW_REQUIRED'],
};

function fakePorts(o: { git?: boolean; code?: number | null; stdout?: string; readyOk?: boolean } = {}) {
  const calls: { run: { argv: readonly string[]; cwd: string; env: Readonly<Record<string, string>>; timeoutMs: number }[]; ready: number[] } = { run: [], ready: [] };
  const ports: CapsulePregatePorts = {
    isGitCheckout: () => o.git ?? true,
    run: async (argv, cwd, env, timeoutMs) => { calls.run.push({ argv, cwd, env, timeoutMs }); return { code: o.code ?? 0, stdout: o.stdout ?? '' }; },
    ready: async (pr) => { calls.ready.push(pr); return o.readyOk ?? true; },
  };
  return { ports, calls };
}

const input = (env: Record<string, string>, hostname = 'elanous-burst-7.asia-northeast3-a.c.x.internal') =>
  ({ pr: 42400, checkout: '/w/capsule/abc', policy: POLICY, env, hostname, hqHost: 'gcp1' as string | null, home: '/home/u' });

test('the declared rule is read from pregate-host-spread.yaml capsule_self_host', () => {
  expect(loadCapsulePregatePolicy()).toEqual(POLICY);
});

test('absent capsule_self_host block = disabled (no guessed host)', () => {
  expect(parseCapsulePregatePolicy('spread:\n  cores_per_slot: 4\n').enabled).toBe(false);
  expect(planCapsulePregate(parseCapsulePregatePolicy('schema: 1\n'), 'gcp4', 'gcp1', 42400, '/home/u')).toEqual({ run: false, reason: 'capsule_self_host disabled' });
});

test('no HQ declared → skipped (fail-closed: never guesses this host is not the HQ)', () => {
  expect(planCapsulePregate(POLICY, 'gcp4', null, 42400, '/home/u')).toEqual({ run: false, reason: 'no HQ declared — cannot tell this host from the HQ' });
});

test('self host name: PREGATE_SELF_HOST, then ELANOUS_HOST, then the short hostname', () => {
  expect(capsuleSelfHost(POLICY, { PREGATE_SELF_HOST: 'GCP4', ELANOUS_HOST: 'gcp3' }, 'x.internal')).toBe('gcp4');
  expect(capsuleSelfHost(POLICY, { ELANOUS_HOST: 'aws1' }, 'x.internal')).toBe('aws1');
  expect(capsuleSelfHost(POLICY, {}, 'gcp3.c.project.internal')).toBe('gcp3');
});

test('self host → pregate --light on THIS host from the checkout · PASS → gh pr ready', async () => {
  const { ports, calls } = fakePorts({ stdout: 'PREGATE_NOTE x\n{"status": "LIGHT_PASS_NOT_FULL_GATE", "receipt": "/tmp/r/receipt.json"}\n' });
  const out = await runCapsulePregate(input({ ELANOUS_HOST: 'gcp4', PATH: '/usr/bin' }), ports);
  expect(out).toEqual({ state: 'ready', host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · #42400 ready' });
  expect(calls.run).toHaveLength(1);
  expect(calls.run[0]!.argv).toEqual(['python3', '/home/u/elanous-hq/seat-state/RES/tools/pregate.py', '42400', '--host', 'gcp4', '--light']);
  expect(calls.run[0]!.cwd).toBe('/w/capsule/abc');
  expect(calls.run[0]!.timeoutMs).toBe(2_400_000);
  expect(calls.run[0]!.env).toEqual({ ELANOUS_HOST: 'gcp4', PATH: '/usr/bin', PREGATE_SELF_HOST: 'gcp4', PREGATE_NO_AUTO_READY: '1' });
  expect(calls.ready).toEqual([42400]);
});

test('FAIL (red receipt) → stays draft, ready never called', async () => {
  const { ports, calls } = fakePorts({ code: 1, stdout: '{"status": "GATES_FAILED", "receipt": "/tmp/r/receipt.json"}\n' });
  const out = await runCapsulePregate(input({ PREGATE_SELF_HOST: 'gcp3' }), ports);
  expect(out).toEqual({ state: 'draft', host: 'gcp3', status: 'GATES_FAILED', line: 'capsule pregate on gcp3: GATES_FAILED (exit 1) · #42400 stays draft' });
  expect(calls.ready).toEqual([]);
});

test('PASS status with a non-zero exit (receipt sync red) → stays draft', async () => {
  const { ports, calls } = fakePorts({ code: 4, stdout: '{"status": "LIGHT_PASS_NOT_FULL_GATE"}\n{"status": "RECEIPT_SYNC_RED"}\n' });
  const out = await runCapsulePregate(input({ PREGATE_SELF_HOST: 'gcp3' }), ports);
  expect(out.state).toBe('draft');
  expect(out.line).toBe('capsule pregate on gcp3: RECEIPT_SYNC_RED (exit 4) · #42400 stays draft');
  expect(calls.ready).toEqual([]);
});

test('non-git checkout → clear refusal, pregate not run, stays draft', async () => {
  const { ports, calls } = fakePorts({ git: false });
  const out = await runCapsulePregate(input({ PREGATE_SELF_HOST: 'aws1' }), ports);
  expect(out).toEqual({ state: 'draft', host: 'aws1', status: null,
    line: 'capsule pregate refused: /w/capsule/abc is not a git checkout — run from inside the PR checkout (the head object is pushed from it) · #42400 stays draft' });
  expect(calls.run).toEqual([]);
  expect(calls.ready).toEqual([]);
});

test('on the HQ → skipped: no local pregate, no ready', async () => {
  const { ports, calls } = fakePorts();
  const out = await runCapsulePregate(input({}, 'gcp1.c.project.internal'), ports);
  expect(out).toEqual({ state: 'skipped', line: 'capsule pregate skipped: gcp1 is the HQ — no local pregate here' });
  expect(calls.run).toEqual([]);
});

test('ready refused by gh → stays draft with the reason', async () => {
  const { ports } = fakePorts({ stdout: '{"status": "GATES_PASS_REVIEW_REQUIRED"}\n', readyOk: false });
  const out = await runCapsulePregate(input({ PREGATE_SELF_HOST: 'gcp4' }), ports);
  expect(out.line).toBe('capsule pregate on gcp4: GATES_PASS_REVIEW_REQUIRED · gh pr ready #42400 failed — stays draft');
});

test('pregateStatus reads the LAST JSON status line', () => {
  expect(pregateStatus('{"status": "A"}\nnoise\n{"status": "B"}\n')).toBe('B');
  expect(pregateStatus('no json\n')).toBe(null);
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

test('driver: a done capsule with a commit past its base runs afterDone with its head before cleanup; the line is in collect', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-pregate-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh',
      runtimes: { sh: ['sh', '-c', 'git checkout -q -b pr-branch && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine && echo {goal}'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const seen: { worktree: string; head: string }[] = [];
    const livePolicyPath = workerFleetPolicyPath();
    const policyPath = join(repo, '.git', 'worker-fleet.yaml');
    writeFileSync(policyPath, readFileSync(livePolicyPath, 'utf8').replace('capsule_outer_checks_only: true', 'capsule_outer_checks_only: false'));
    const d = createChildHarnessFleetDriver({ ...HOST, prHead: () => ({ branch: 'pr-branch', head: git(repo, 'rev-parse', 'pr-branch').trim(), state: 'OPEN', crossRepository: false }) }, {
      policyPath,
      salvagePushPolicy: null,
      shipToHqPolicy: null,
      rulesGatePolicy: null,
      continueSettings: loadChildHarnessContinueSettings(livePolicyPath),
      afterDone: async (worktree, head) => { seen.push({ worktree, head }); return { state: 'ready', host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · #1 ready' }; },
    });
    const s = await d.spawn({ goal: 'CHILD_HARNESS_END done one commit https://github.com/o/r/pull/42001 sha 0123456789abcdef receipt artifacts/receipt.json', owner: 'test', params: { repo } }, policy, () => {});
    const c = await d.cleanup!(s.ref, policy);   // awaits the end — afterDone ran before the worktree was removed
    expect(d.end(s.ref)?.state).toBe('done');
    expect(c.removed).toEqual([join(repo, '.worktrees', 'capsule', s.ref)]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.worktree).toBe(join(repo, '.worktrees', 'capsule', s.ref));
    expect(seen[0]!.head).toMatch(/^[0-9a-f]{40}$/);
    expect(seen[0]!.head).not.toBe(git(repo, 'rev-parse', 'main').trim());
    expect((await d.collect(s.ref, policy, 'done')).tail).toContain('capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · #1 ready');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('driver: a done capsule with NO commit past its base is never gated', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-pregate-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh', runtimes: { sh: ['sh', '-c', 'echo {goal}'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const seen: string[] = [];
    const d = createChildHarnessFleetDriver(HOST, { afterDone: async (_w, head) => { seen.push(head); return { state: 'skipped', line: 'x' }; } });
    const s = await d.spawn({ goal: 'CHILD_HARNESS_END done nothing https://github.com/o/r/pull/42002 sha 0123456789abcdef receipt artifacts/receipt.json', owner: 'test', params: { repo } }, policy, () => {});
    await d.cleanup!(s.ref, policy);
    expect(d.end(s.ref)?.state).toBe('done');
    expect(seen).toEqual([]);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('RESERVED-R2-CAPSULE-GATE-2: active newWorkHold refuses new admission without stopping an admitted capsule', async () => {
  const newAdmission = fakePorts({ stdout: '{"status":"LIGHT_PASS_NOT_FULL_GATE"}\n' });
  const refused = await runCapsulePregate(
    { ...input({ PREGATE_SELF_HOST: 'gcp4' }), newWorkHold: 'capture hold active' },
    newAdmission.ports,
  );
  expect(refused).toEqual({
    state: 'draft',
    host: 'gcp4',
    status: null,
    line: 'capsule pregate refused: newWorkHold active on gcp4: capture hold active · #42400 stays draft',
  });
  expect(newAdmission.calls.run).toEqual([]);
  expect(newAdmission.calls.ready).toEqual([]);

  const admitted = fakePorts({ stdout: '{"status":"LIGHT_PASS_NOT_FULL_GATE"}\n' });
  const completed = await runCapsulePregate(
    { ...input({ PREGATE_SELF_HOST: 'gcp4' }), newWorkHold: { active: true, reason: 'capture hold active' }, admitted: true },
    admitted.ports,
  );
  expect(completed).toEqual({
    state: 'ready',
    host: 'gcp4',
    status: 'LIGHT_PASS_NOT_FULL_GATE',
    line: 'capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · #42400 ready',
  });
  expect(admitted.calls.run).toHaveLength(1);
  expect(admitted.calls.ready).toEqual([42400]);

  let prLookedUp = 0;
  const afterRefused = await capsulePregateAfterDone('/w/capsule/abc', 'a'.repeat(40), {
    policy: POLICY,
    env: { PREGATE_SELF_HOST: 'gcp4' },
    hostname: 'gcp4.c.project.internal',
    hqHost: 'gcp1',
    newWorkHold: true,
    ports: fakePorts().ports,
    prForHead: async () => {
      prLookedUp += 1;
      return 42401;
    },
  });
  expect(afterRefused).toEqual({
    state: 'draft',
    host: 'gcp4',
    status: null,
    line: 'capsule pregate refused: newWorkHold active on gcp4: reserved',
  });
  expect(prLookedUp).toBe(0);
});
