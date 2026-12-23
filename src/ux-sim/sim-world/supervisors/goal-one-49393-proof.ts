import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dispatchOnce, fileDeskStore, isInfraOutcome, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot, loadJobKinds, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49393-PROOF',
  title: 'Generated remote receipts carry child failures into desk retry',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'remote');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Simulation');
    git('config', 'user.email', 'simulation@example.invalid');
    put('src/a.ts', 'export const a = 1;\n');
    put('src/a.test.ts', 'export const test = true;\n');
    put('scripts/ratchets/example.test.ts', 'export const test = true;\n');
    // The remote fixture exposes only the import-scope facts required by delta selection.
    put('src/self-implement/pwa-import-graph.ts', "exports.reverseImportAffectedRoots = () => ({ receiptScope: true, roots: new Set(['src/a.ts']) });\n");
    git('add', '-A'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', base);
    put('src/a.ts', 'export const a = 2;\n');
    git('add', '-A'); git('commit', '-qm', 'head');
    const head = git('rev-parse', 'HEAD');
    // The remote process runs the unmodified generated script; intercept only its child-process boundary.
    const preload = join(ctx.universeRoot, 'remote-child.cjs');
    writeFileSync(preload, `const cp = require('node:child_process');
const real = cp.spawnSync;
cp.spawnSync = (cmd, args, opts) => {
  if (cmd !== 'bun') return real(cmd, args, opts);
  if (process.env.SCENE_CASE === 'timeout' && args[0] === 'run' && args[1] === 'test:deterministic')
    return { status: null, signal: 'SIGKILL', error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), stdout: '', stderr: '' };
  if (process.env.SCENE_CASE === 'delta' && args[1] === 'scripts/ci-typecheck-changed.ts')
    return { status: null, signal: 'SIGKILL', stdout: '', stderr: '' };
  return { status: 0, signal: null, stdout: '1 pass\\n0 fail\\n', stderr: '' };
};\n`);
    const root = join(ctx.universeRoot, 'state');
    const seat = join(ctx.universeRoot, 'seat');
    let now = Date.parse('2026-12-23T00:00:00Z');
    const store = fileDeskStore(deskRoot(root), () => now);
    const kinds = loadJobKinds();
    const dispatch = (hosts: string[]) => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'controller', alive: () => true,
      kill: () => {}, launch: () => 1234, room: () => hosts.map(host => ({ host, free: 1 })) });
    for (const [i, mode] of (['timeout', 'delta'] as const).entries()) {
      const pr = String(70001 + i);
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'simulation', params: { pr, head } }, now).job;
      assert.deepEqual(dispatch(['host-a']).launched.map(x => x.host), ['host-a']);
      let payload: any;
      const result = runJobOnce(root, job.key, () => now, { execPregateLight: j => runPregateLightJob(j, {
        stateRoot: root, seatState: seat, timeoutMs: 60_000, now: () => now,
        ratchet: { tests: ['scripts/ratchets/example.test.ts'], timeoutSec: 60 },
        ensureCommit: () => ({ ok: true }),
        delta: () => mode === 'delta' ? { parentHead: base, measuredMain: base, files: ['src/a.ts'], focused: ['src/a.test.ts'], parentLane: 'fixture', parentDigest: 'fixture' } : null,
        runRemote: (_head, script, timeout) => {
          const child = spawnSync('node', ['-r', preload, '-e', script], { cwd: repo, encoding: 'utf8', timeout, env: { ...process.env, SCENE_CASE: mode } });
          assert.equal(child.error, undefined, String(child.error));
          const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n([^\n]+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(child.stdout);
          assert.ok(match, `missing remote receipt: ${child.stderr} ${child.stdout}`);
          payload = JSON.parse(match[1]!);
          return { kind: 'done', rc: child.status ?? 1, stdout: child.stdout, stderr: child.stderr };
        },
      }) });
      const step = payload.steps.find((s: { name: string }) => s.name === (mode === 'timeout' ? 'ratchet' : 'changed-tsc'));
      assert.ok(step, JSON.stringify(payload));
      assert.equal(step.exit, 1);
      assert.equal(step.signal, 'SIGKILL');
      if (mode === 'timeout') assert.equal(step.timedOut, true);
      else assert.equal(payload.deltaParent, base, 'delta path must actually run');
      assert.ok(result && isInfraOutcome(result), JSON.stringify(result));
      assert.equal(result.status, 'failed');
      assert.equal(result.result?.rc, null);
      assert.equal(existsSync(join(seat, 'RES', 'evidence', 'PREGATE-RED', `${pr}-${head.slice(0, 12)}-host-a`)), false);
      now += 30_000;
      const retry = dispatch(['host-a', 'host-b']);
      assert.deepEqual(retry.infraRequeued?.map(x => x.avoid), ['host-a']);
      assert.deepEqual(retry.launched.map(x => x.host), ['host-b']);
      ctx.recorder.event('remote.child-failure', { mode, step, status: result.status, rc: result.result?.rc, retry: 'host-b' });
      // Finish the retried fixture before the next independent case.
      store.write({ ...store.read(job.key)!, status: 'failed', result: { rc: null, why: 'fixture finished' } });
    }
    return { ok: true };
  },
}];
