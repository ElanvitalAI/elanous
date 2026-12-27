import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveRealWork } from '../../../res-graphs/machine-prepare.js';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './goal-spot-stuck-commit-unknown-dd0e44-proof.js';

// Proof-only: production fix FIRST-WORK-ANY-HEAD landed in #54613 before this PR.
test('the production repair is an ancestor and its parent used the failing HEAD-only base', () => {
  const fix = '83ac66f40c7cd21c653e43228b45335201c50708';
  const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', fix, 'HEAD'], { encoding: 'utf8' });
  expect(ancestry.status).toBe(0);
  const before = spawnSync('git', ['show', `${fix}^:src/res-graphs/machine-prepare.ts`], { encoding: 'utf8' });
  const repaired = spawnSync('git', ['show', `${fix}:src/res-graphs/machine-prepare.ts`], { encoding: 'utf8' });
  expect(before.status).toBe(0);
  expect(repaired.status).toBe(0);
  expect(before.stdout).toContain('base=$(git rev-parse HEAD)');
  expect(repaired.stdout).toContain("refs/heads/main^{commit}");
});

test('unborn HEAD succeeds with the repair and fails with the pre-repair implementation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-commit-proof-'));
  try {
    const events: Array<{ kind: string; data: any }> = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as never);
    expect(result).toEqual({ ok: true });
    const evidence = events.find(e => e.kind === 'spot.commit.unborn-head')?.data;
    expect(evidence.results.map((r: { exit: string }) => r.exit)).toEqual(['ready', 'ready']);
    expect(evidence.emptyExit).toBe('limited');

    // Read the actual pre-fix production script, not a second implementation of it.
    const old = spawnSync('git', ['show', '83ac66f40c^:src/res-graphs/machine-prepare.ts'], { encoding: 'utf8' });
    expect(old.status).toBe(0);
    const script = /const COMMIT = String\.raw`([\s\S]*?)`;\nconst STORE/.exec(old.stdout)?.[1];
    expect(script).toBeDefined();
    const home = join(root, 'home-spot-gcp-12241214-b4512ab7');
    const work = liveRealWork({
      hqRepo: () => join(root, 'hq.git'), repoDir: '$HOME/elanous-hq/repo.git', brain: () => null,
      timeoutMs: 20_000, // 출처: #56649 same local test boundary
      ssh: async (_host, current) => {
        const start = current.indexOf('set -e\n');
        if (start < 0 || !script) throw new Error('production commit script not found');
        const r = spawnSync('bash', ['-s'], { input: current.slice(0, start) + script, encoding: 'utf8', env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
      },
    });
    const failure = await work.commit('spot-gcp-12241214-b4512ab7');
    expect(failure).toMatch(/^no commit came out:/);
    console.log(`pre-repair unborn HEAD: ${failure}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('current machine-prepare.ts carries FIRST-WORK-ANY-HEAD and also recovers via refs/remotes/origin/main', async () => {
  const currentSource = readFileSync(resolve(import.meta.dir, '../../../res-graphs/machine-prepare.ts'), 'utf8');
  expect(currentSource).toContain('FIRST-WORK-ANY-HEAD');
  expect(currentSource).toContain("refs/remotes/origin/main^{commit}");
  expect(currentSource).toContain("refs/heads/main^{commit}");

  const old = spawnSync('git', ['show', '83ac66f40c^:src/res-graphs/machine-prepare.ts'], { encoding: 'utf8' });
  expect(old.status).toBe(0);
  expect(old.stdout).not.toContain('FIRST-WORK-ANY-HEAD');

  const root = mkdtempSync(join(tmpdir(), 'spot-commit-remote-ref-'));
  try {
    const seed = join(root, 'seed');
    const hq = join(root, 'hq.git');
    const home = join(root, 'home');
    const repo = join(home, 'elanous-hq', 'repo.git');
    mkdirSync(seed, { recursive: true });
    mkdirSync(join(home, 'elanous-hq'), { recursive: true });

    const runGit = (cwd: string | undefined, ...args: string[]) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
      return r.stdout.trim();
    };

    runGit(seed, 'init', '-q', '-b', 'main');
    writeFileSync(join(seed, 'README.md'), 'hq\n');
    runGit(seed, 'add', 'README.md');
    runGit(seed, 'commit', '-qm', 'init');
    runGit(undefined, 'clone', '-q', '--bare', seed, hq);

    runGit(undefined, 'init', '-q', '--bare', '-b', 'master', repo);
    runGit(undefined, '--git-dir=' + repo, 'fetch', '-q', hq, 'refs/heads/main:refs/remotes/origin/main');
    runGit(undefined, '--git-dir=' + repo, 'config', 'user.name', 'spot-remote-only');
    runGit(undefined, '--git-dir=' + repo, 'config', 'user.email', 'spot-remote-only@localhost');

    const work = liveRealWork({
      hqRepo: () => hq,
      repoDir: '$HOME/elanous-hq/repo.git',
      brain: () => null,
      timeoutMs: 20_000,
      ssh: async (_host, script) => {
        const r = spawnSync('bash', ['-s'], {
          input: script,
          encoding: 'utf8',
          env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
        });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
      },
    });
    expect(await work.commit('spot-remote-only')).toBeNull();
    expect(runGit(undefined, '--git-dir=' + repo, 'for-each-ref', 'refs/elanous')).toBe('');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('commit rejects failed, timed out, empty and malformed remote answers', async () => {
  for (const reply of [
    { status: 1, stdout: '', stderr: 'read failed' },
    { status: null, stdout: '', stderr: '' },
    { status: 0, stdout: '', stderr: '' },
    { status: 0, stdout: 'made unknown\nbundle broken\n', stderr: '' },
  ]) {
    const work = liveRealWork({
      hqRepo: () => { throw new Error('invalid remote answer must not reach HQ'); },
      repoDir: '$HOME/elanous-hq/repo.git', brain: () => null, timeoutMs: 20_000,
      ssh: async () => ({ ...reply, startMs: 0, endMs: 0 }),
    });
    expect(await work.commit('spot-gcp-failure')).toMatch(/^no commit came out:/);
  }
});

// Changes: tests only — origin/main already carries FIRST-WORK-ANY-HEAD; this proves removing it is red on the same scene.
test('the same unborn HEAD is red without the fallback and green with the real path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-commit-fault-'));
  try {
    const seed = join(root, 'seed');
    const hq = join(root, 'hq.git');
    const home = join(root, 'home');
    const repo = join(home, 'elanous-hq', 'repo.git');
    mkdirSync(seed, { recursive: true });
    mkdirSync(join(home, 'elanous-hq'), { recursive: true });

    const runGit = (cwd: string | undefined, ...args: string[]) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
      return r.stdout.trim();
    };

    runGit(seed, 'init', '-q', '-b', 'main');
    writeFileSync(join(seed, 'README.md'), 'hq\n');
    runGit(seed, 'add', 'README.md');
    runGit(seed, 'commit', '-qm', 'init');
    runGit(undefined, 'clone', '-q', '--bare', seed, hq);
    runGit(undefined, 'init', '-q', '--bare', '-b', 'master', repo);
    runGit(undefined, '--git-dir=' + repo, 'fetch', '-q', hq, 'refs/heads/main:refs/remotes/origin/main');
    runGit(undefined, '--git-dir=' + repo, 'config', 'user.name', 'spot-fault');
    runGit(undefined, '--git-dir=' + repo, 'config', 'user.email', 'spot-fault@localhost');
    expect(runGit(undefined, '--git-dir=' + repo, 'symbolic-ref', '--short', 'HEAD')).toBe('master');

    const work = (mutate?: (script: string) => string) => liveRealWork({
      hqRepo: () => hq,
      repoDir: '$HOME/elanous-hq/repo.git',
      brain: () => null,
      timeoutMs: 20_000,
      ssh: async (_host, script) => {
        const input = mutate?.(script) ?? script;
        const r = spawnSync('bash', ['-s'], {
          input,
          encoding: 'utf8',
          env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
        });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
      },
    });

    const base = runGit(undefined, '--git-dir=' + repo, 'rev-parse', 'refs/remotes/origin/main');
    const beforeObjects = runGit(undefined, '--git-dir=' + hq, 'cat-file', '--batch-check', '--batch-all-objects');
    expect(spawnSync('git', ['--git-dir=' + repo, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).status).not.toBe(0);

    const withoutFallback = await work(script => {
      const input = script
        .replace("base=$(git rev-parse -q --verify 'HEAD^{commit}'", 'base=$(git rev-parse HEAD')
        .replace(
          " || git rev-parse -q --verify 'refs/remotes/origin/main^{commit}' || git rev-parse -q --verify 'refs/heads/main^{commit}'",
          '',
        );
      if (input === script) throw new Error('fallback was not found in the real commit script');
      return input;
    }).commit('spot-fault');
    expect(withoutFallback).toMatch(/^no commit came out: fatal: invalid reference: HEAD$/);
    expect(runGit(undefined, '--git-dir=' + hq, 'cat-file', '--batch-check', '--batch-all-objects')).toBe(beforeObjects);
    expect(runGit(undefined, '--git-dir=' + repo, 'rev-parse', 'refs/remotes/origin/main')).toBe(base);
    expect(spawnSync('git', ['--git-dir=' + repo, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).status).not.toBe(0);
    expect(runGit(undefined, '--git-dir=' + repo, 'for-each-ref', 'refs/elanous')).toBe('');
    expect(await work().commit('spot-fault')).toBeNull();
    const afterObjects = runGit(undefined, '--git-dir=' + hq, 'cat-file', '--batch-check', '--batch-all-objects');
    expect(afterObjects.split('\n').filter(row => row.includes(' commit '))).toHaveLength(2);
    expect(runGit(undefined, '--git-dir=' + repo, 'for-each-ref', 'refs/elanous')).toBe('');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('PR #56649 keeps GOAL-SPOT-STUCK-COMMIT-UNKNOWN-DD0E44-PROOF green on both engines, clears proof-only via Changes: tests only, and lands on green receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-56649-proof-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      only: 'GOAL-SPOT-STUCK-COMMIT-UNKNOWN-DD0E44-PROOF',
      stateRoot: root,
      runId: 'proof',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    for (const row of summary.scenarios) if (row.verdict !== 'pass') console.error(JSON.stringify(row));
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);

    const repoRoot = resolve(import.meta.dir, '../../../..');
    const policy = parseLandTrainPolicy(readFileSync(join(repoRoot, 'graphs/policies/land-train.yaml'), 'utf8'));
    const cell = 'SPOT-STUCK-COMMIT-UNKNOWN-DD0E44';
    const testsOnlyBody =
      'Changes: tests only — origin/main already contains FIRST-WORK-ANY-HEAD (#54613); this PR adds the same-scene red-without/green-with proof and land-repair verification.';
    const files = [
      { path: 'src/ux-sim/sim-world/supervisors/goal-spot-stuck-commit-unknown-dd0e44-proof.ts', removed: '0' },
      { path: 'src/ux-sim/sim-world/supervisors/goal-spot-stuck-commit-unknown-dd0e44-proof.sim.test.ts', removed: '0' },
      { path: 'src/ux-sim/worlds/expect/supervisors/goal-spot-stuck-commit-unknown-dd0e44-proof.json', removed: '0' },
      { path: 'src/ux-sim/worlds/packs/supervisors/goal-spot-stuck-commit-unknown-dd0e44-proof.yaml', removed: '0' },
    ];
    const baseFacts: ProofFacts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: `칸: ${cell}`,
      names: [cell],
      cells: [{ id: cell, kind: 'code', owner: 'OP' }],
    };
    const expectedRefusal = `proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    expect(proofOnly(files, baseFacts)).toEqual({ cell, owner: 'OP', reason: expectedRefusal });
    expect(proofOnly(files, { ...baseFacts, body: 'Changes: tests only —   ' })?.cell).toBe(cell);
    expect(proofOnly(files, { ...baseFacts, body: testsOnlyBody })).toBeNull();
    expect(proofOnly([...files, { path: 'src/res-graphs/machine-prepare.ts', removed: '1' }], baseFacts)).toBeNull();

    const oldHead = '63c515229ef1480bd2b46c5f3d9b0de785510fc0';
    const repairedHead = '56649repaired'.padEnd(40, 'b');
    const pr: PrInfo = {
      number: 56649,
      title: `fleet: ${cell} — implement board cell ${cell}`,
      body: testsOnlyBody,
      head: repairedHead,
      base: 'main',
      draft: false,
      state: 'OPEN',
      author: 'fixture',
      files: files.map(f => f.path),
    };
    const green: Receipt = {
      dir: root,
      rawDir: root,
      head: repairedHead,
      host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/goal-spot-stuck-commit-unknown-dd0e44-proof.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];
    for (const [name, receipt] of [
      ['missing', null],
      ['stale', { ...green, head: oldHead }],
      ['failed', { ...green, focusedExit: 1 }],
      ['green', green],
    ] as const) {
      const stateRoot = join(root, 'tick', name);
      mkdirSync(stateRoot, { recursive: true });
      const tick = await tickLand({
        stateRoot,
        now: () => new Date('2026-12-26T04:00:00Z'),
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: () => receipt,
        olderReceiptHead: () => null,
        focused: r => (r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 }),
        security: () => [],
        land: async () => {
          attempts.push(name);
          return { rc: 0, text: '' };
        },
        post: () => {},
        record: () => {},
      });
      expect(tick.error).toBeUndefined();
    }
    expect(attempts).toEqual(['green']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);

test('proof-only review records that this PR changes tests, not the production repair', () => {
  const repoRoot = resolve(import.meta.dir, '../../../..');
  const review = readFileSync(join(repoRoot, '.rules/reviews/LAND-REPAIR-56649.md'), 'utf8');
  expect(review).toContain('Changes: tests only — origin/main already contains FIRST-WORK-ANY-HEAD (#54613);');
  expect(review).toContain('this PR adds the same-scene red-without/green-with proof and land-repair verification.');
  expect(readFileSync(join(repoRoot, 'src/res-graphs/machine-prepare.ts'), 'utf8')).toContain('FIRST-WORK-ANY-HEAD');
});

test('the proof scene uses its checked-in green contract on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-commit-contract-'));
  try {
    const expectFile = resolve(import.meta.dir, '../../worlds/expect/supervisors/goal-spot-stuck-commit-unknown-dd0e44-proof.json');
    const expected = JSON.parse(readFileSync(expectFile, 'utf8')) as {
      entries: Record<string, { expect: string; greenSince: string; reason: string }>;
    };
    const contract = expected.entries['supervisors/GOAL-SPOT-STUCK-COMMIT-UNKNOWN-DD0E44-PROOF'];
    expect(contract).toEqual({
      expect: 'green',
      greenSince: '2026-12-25',
      reason: 'Proof-only: #54613 fixed production. Two machines pass with unborn HEAD; an empty repo fails closed. The adjacent test exercises the pre-fix script.',
    });

    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'GOAL-SPOT-STUCK-COMMIT-UNKNOWN-DD0E44-PROOF',
      stateRoot: root,
      runId: 'spot-commit-contract',
      engine: 'both',
      seed: 1,
      expectBaseFile: expectFile,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
