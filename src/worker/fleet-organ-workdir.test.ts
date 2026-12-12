import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHandFleetDriver, type HandElsRequest } from './fleet-hand.js';
import { createTaFleetDriver } from './fleet-ta.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from './fleet.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from './workdir-contract.js';
import type { TaWorkerEnvelope } from '../orchestrate/ta-worker.js';

test('hand and TA launch from the parent workdir contract and reject a foreign universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-organ-'));
  try {
    const stateRoot = join(root, 'test');
    const contract = resolveElanWorkdirContract({
      run: 'run', universe: 'test', prodRoot: join(root, 'prod'), stateRoot, configDir: stateRoot,
      stateDirSource: 'explicit', runtimeRoot: root, execPath: '/synthetic/bun', installed: false,
      installedEln: null, repo: null, worktreeRoot: null, salvageRoot: null,
      parentEnv: { PATH: '/usr/bin:/bin', LANG: 'C', SYNTHETIC_SECRET: 'discard' },
    }, loadElanWorkdirPolicy());
    const requests: HandElsRequest[] = [];
    const envelopes: TaWorkerEnvelope[] = [];
    const hand = createHandFleetDriver(async (request) => {
      requests.push(request);
      return { exitCode: 0, message: '{"pane":"p1"}' };
    });
    const ta = createTaFleetDriver({
      onLifecycle: () => () => {},
      runTa: async (request) => { envelopes.push(request); throw new Error('synthetic completion'); },
    });
    const policy = loadWorkerFleetPolicy();
    const request = { owner: 'OP', cellId: 'fixture', params: { ws: 'fixture', cwd: root } };
    for (const driver of [hand, ta]) {
      const spawn = (workdir: unknown) => driver.spawn({ ...request, params: { ...request.params, ...(driver.id === 'ta' ? { graph: join(root, 'fixture.yaml') } : {}), workdir } }, policy.drivers[driver.id]!, () => {}, policy);
      await expect(spawn({ ...contract, worldUniverse: 'prod' })).rejects.toThrow('universe-mismatch');
      await spawn(contract);
    }

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ op: 'new', command: ['/synthetic/bun', join(root, 'bin', 'elanous.mjs'), '--config-dir', stateRoot] });
    const graph = envelopes[0]!;
    expect(graph.cwd).toStartWith(join(stateRoot, 'elans/runs/'));
    expect(graph.runOptions?.workdir?.env).toMatchObject({ ELANOUS_STATE_DIR: stateRoot, LANG: 'C' });
    expect(graph.runOptions?.workdir?.env.SYNTHETIC_SECRET).toBeUndefined();
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('an unparsed pane keeps an ignored-file checkout for its owner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-organ-nopane-'));
  const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  try {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'wt/hand-body'), { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'hand@example.test']);
    git(repo, ['config', 'user.name', 'hand']);
    writeFileSync(join(repo, 'README'), 'base\n');
    writeFileSync(join(repo, '.gitignore'), 'secret\n');
    git(repo, ['add', 'README', '.gitignore']);
    git(repo, ['commit', '-qm', 'base']);
    git(repo, ['rev-parse', 'HEAD']);
    const stateRoot = join(root, 'test');
    const run = resolveElanWorkdirContract({
      run: 'run', universe: 'test', prodRoot: join(root, 'prod'), stateRoot, configDir: stateRoot,
      stateDirSource: 'explicit', runtimeRoot: root, execPath: '/synthetic/bun', installed: false,
      installedEln: null, repo, worktreeRoot: 'wt', salvageRoot: null,
      parentEnv: { PATH: '/usr/bin:/bin', LANG: 'C' },
    }, loadElanWorkdirPolicy());
    const policy = loadWorkerFleetPolicy();
    const store = new WorkerRegistryStore(':memory:');
    try {
      for (const answer of ['not-json', '{"pane":123}', '{"pane":{}}']) {
        const hand = createHandFleetDriver(async () => ({ exitCode: 0, message: answer }));
        const fleet = createWorkerFleet({ store, drivers: [hand], policy });
        const spawned = await fleet.spawn({ target: 'hand', owner: 'OP', cellId: 'fixture', params: { ws: 'fixture', cwd: root, workdir: run } });
        expect(spawned.ok).toBe(true);
        if (!spawned.ok) throw new Error(spawned.refused);
        expect(spawned.workerId).toStartWith('unparsed:');
        const result = await fleet.collect(spawned.workerId);
        expect('refused' in result).toBe(false);
        if ('refused' in result) throw new Error(result.refused);
        expect(result.state).toBe('failed');
        expect(result.result?.summary).toContain(`els new answered without a pane: ${answer}`);
        expect(result.cleanup?.left).toHaveLength(1);
        const worktree = result.cleanup!.left[0]!.path;
        expect(store.getWorker(spawned.workerId)?.actualState).toBe('failed');
        expect(existsSync(worktree)).toBe(true);
        writeFileSync(join(worktree, 'secret'), 'keep\n');
        const kept = await fleet.collect(spawned.workerId);
        expect('refused' in kept).toBe(false);
        if ('refused' in kept) throw new Error(kept.refused);
        expect(kept.cleanup?.left.map(item => item.path)).toEqual([worktree]);
        expect(existsSync(join(worktree, 'secret'))).toBe(true);
      }
    } finally {
      store.close();
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('a normal hand pane leaves its checkout when ignored files exist', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-organ-ignored-'));
  const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  try {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'wt/hand-body'), { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'hand@example.test']);
    git(repo, ['config', 'user.name', 'hand']);
    writeFileSync(join(repo, 'README'), 'base\n');
    writeFileSync(join(repo, '.gitignore'), 'secret\n');
    git(repo, ['add', 'README', '.gitignore']);
    git(repo, ['commit', '-qm', 'base']);
    const stateRoot = join(root, 'test');
    const run = resolveElanWorkdirContract({
      run: 'run', universe: 'test', prodRoot: join(root, 'prod'), stateRoot, configDir: stateRoot,
      stateDirSource: 'explicit', runtimeRoot: root, execPath: '/synthetic/bun', installed: false,
      installedEln: null, repo, worktreeRoot: 'wt', salvageRoot: null,
      parentEnv: { PATH: '/usr/bin:/bin', LANG: 'C' },
    }, loadElanWorkdirPolicy());
    let worktree = '';
    const hand = createHandFleetDriver(async (request) => {
      if (request.op === 'new') worktree = request.cwd;
      return { exitCode: 0, message: request.op === 'new' ? '{"pane":"p1"}' : 'ok' };
    });
    const store = new WorkerRegistryStore(':memory:');
    try {
      const fleet = createWorkerFleet({ store, drivers: [hand] });
      const spawned = await fleet.spawn({ target: 'hand', owner: 'OP', params: { ws: 'fixture', cwd: root, workdir: run } });
      expect(spawned).toEqual({ ok: true, workerId: 'worker-p1', driver: 'hand', selection: null });
      writeFileSync(join(worktree, 'secret'), 'keep\n');
      const stopped = await fleet.stop('worker-p1', 'fixture done');
      expect(stopped.ok).toBe(true);
      const result = await fleet.collect('worker-p1');
      expect('refused' in result).toBe(false);
      if ('refused' in result) throw new Error(result.refused);
      expect(result.cleanup?.left.map(item => item.path)).toEqual([worktree]);
      expect(existsSync(join(worktree, 'secret'))).toBe(true);
      const repeated = await hand.cleanup!('p1', loadWorkerFleetPolicy().drivers.hand!);
      expect(repeated.left.map(item => item.path)).toEqual([worktree]);
    } finally {
      store.close();
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
