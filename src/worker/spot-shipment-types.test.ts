import { test, expect } from 'bun:test';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { finishSpotRepair, finishSpotImplementation } from './spot-repair.js';
import { loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes.js';
import type { BatchEnvelope } from './fleet-batch.js';

test('spot shipment checks the worker commit before publishing repair and implementation', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-types-'));
  try {
    const work = join(root, 'work'), hq = join(root, 'hq'), forge = join(root, 'forge'), bin = join(root, 'bin');
    mkdirSync(work); mkdirSync(bin);
    const run = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    run(work, 'init', '-q', '-b', 'main');
    run(work, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
    const base = run(work, 'rev-parse', 'HEAD');
    run(work, 'update-ref', 'refs/remotes/origin/main', base);
    run(work, 'init', '-q', '--bare', forge);
    run(work, 'push', '-q', forge, 'HEAD:refs/heads/main', 'HEAD:refs/heads/pr-branch');
    run(work, 'checkout', '-qb', 'capsule/test');
    run(work, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'work', '--allow-empty');
    const head = run(work, 'rev-parse', 'HEAD');
    run(work, 'clone', '-q', forge, hq);
    const ssh = join(root, 'ssh');
    writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\nexport PATH='${bin}':$PATH\neval "$1"\n`); chmodSync(ssh, 0o755);
    const compiler = join(bin, 'bun');
    const policy0 = loadFleetConductorPolicy();
    const policy = { ...policy0, placement: { ...policy0.placement, remoteRepo: work }, ship: { ...policy0.ship, remote: 'origin', gitSsh: ssh, labels: [] } };
    const env = (summary: string): BatchEnvelope => ({ id: 'test', goal: 'test', lane: 'test', workerId: null, left: [], state: 'done', summary });
    const read = () => ({ state: 'OPEN', crossRepository: false, branch: 'pr-branch', head: base });
    const target = { pr: 42, branch: 'pr-branch', head: base };
    const repair = () => finishSpotRepair(hq, 'sim', target, read, policy, env(`CAPSULE_SHIP test branch=capsule/test head=${head} original=${base}`));
    const impl = () => finishSpotImplementation(hq, 'sim', 'test', policy, env(`CAPSULE_SHIP test branch=capsule/test head=${head}`), ((args: string[]) => ({ ok: true, stdout: Buffer.from(args[1] === 'list' ? '[]' : 'https://example.invalid/pull/123'), stderr: Buffer.alloc(0) })) as never);
    writeFileSync(compiler, '#!/bin/sh\necho "src/bad.ts(1,1): error TS2322: bad type"\nexit 1\n'); chmodSync(compiler, 0o755);
    for (const result of [repair(), impl()]) { expect(result.state).toBe('failed'); expect(result.summary).toContain('src/bad.ts'); }
    expect(run(work, '--git-dir', forge, 'rev-parse', 'refs/heads/pr-branch')).toBe(base);
    writeFileSync(compiler, '#!/bin/sh\necho compiler unavailable >&2\nexit 127\n');
    const unavailable = repair(); expect(unavailable.state).toBe('failed'); expect(unavailable.summary).toContain('compiler unavailable');
    expect(run(work, 'rev-parse', 'refs/heads/capsule/test')).toBe(head);
    writeFileSync(compiler, `#!/bin/sh\ngit update-ref refs/heads/capsule/test ${base}\nexit 0\n`);
    const moved = repair(); expect(moved.state).toBe('failed'); expect(moved.summary).toContain('changed during type check');
    expect(run(work, '--git-dir', forge, 'rev-parse', 'refs/heads/pr-branch')).toBe(base);
    run(work, 'update-ref', 'refs/heads/capsule/test', head);
    writeFileSync(compiler, '#!/bin/sh\nexit 0\n');
    expect(repair().state).toBe('done');
    expect(run(work, '--git-dir', forge, 'rev-parse', 'refs/heads/pr-branch')).toBe(head);
    const good = impl(); if (good.state !== 'done') throw new Error(good.summary); expect(good.summary).toContain(head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('spot shipment checks a detached capsule ref when the worker repo is on another branch', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-types-detached-'));
  try {
    const work = join(root, 'work'), hq = join(root, 'hq'), forge = join(root, 'forge'), bin = join(root, 'bin');
    mkdirSync(work); mkdirSync(bin);
    const run = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    run(work, 'init', '-q', '-b', 'main');
    run(work, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
    const base = run(work, 'rev-parse', 'HEAD');
    run(work, 'update-ref', 'refs/remotes/origin/main', base);
    run(work, 'init', '-q', '--bare', forge);
    run(work, 'push', '-q', forge, 'HEAD:refs/heads/main', 'HEAD:refs/heads/pr-branch');
    run(work, 'checkout', '-qb', 'capsule/detached');
    run(work, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'work', '--allow-empty');
    const head = run(work, 'rev-parse', 'HEAD');
    // Return the main worker checkout to main with an untracked directory, matching a removed capsule worktree.
    run(work, 'checkout', '-q', 'main');
    mkdirSync(join(work, '.elanous-test'));
    run(work, 'clone', '-q', forge, hq);
    const ssh = join(root, 'ssh');
    writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\nexport PATH='${bin}':$PATH\neval "$1"\n`); chmodSync(ssh, 0o755);
    const compiler = join(bin, 'bun');
    const policy0 = loadFleetConductorPolicy();
    const policy = { ...policy0, placement: { ...policy0.placement, remoteRepo: work }, ship: { ...policy0.ship, remote: 'origin', gitSsh: ssh, labels: [] } };
    const env = (summary: string): BatchEnvelope => ({ id: 'test', goal: 'test', lane: 'test', workerId: null, left: [], state: 'done', summary });
    const read = () => ({ state: 'OPEN', crossRepository: false, branch: 'pr-branch', head: base });
    const target = { pr: 42, branch: 'pr-branch', head: base };
    const repair = () => finishSpotRepair(hq, 'sim', target, read, policy, env(`CAPSULE_SHIP test branch=capsule/detached head=${head} original=${base}`));
    writeFileSync(compiler, '#!/bin/sh\necho "src/bad.ts(1,1): error TS2322: bad type"\nexit 1\n'); chmodSync(compiler, 0o755);
    const failed = repair();
    expect(failed.state).toBe('failed');
    expect(failed.summary).toContain('src/bad.ts');
    writeFileSync(compiler, '#!/bin/sh\nexit 0\n');
    const passed = repair();
    expect(passed.state).toBe('done');
    expect(run(work, '--git-dir', forge, 'rev-parse', 'refs/heads/pr-branch')).toBe(head);
    expect(run(work, 'worktree', 'list').split('\n').filter(Boolean).length).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
