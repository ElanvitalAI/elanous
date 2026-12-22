import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runArgv, runSteps, type Assignment } from '../../../kit/compute-grant/spot-run.js';
import { bundleHash } from '../../../kit/compute-grant/spot-hq.js';
import { terminateTree } from '../../../shell-primitive/terminate-tree.js';
import { installBrainToken } from '../../../kit/compute-grant/worker-local.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PULL-ABORT-TREE', title: 'Windows argv abort kills the child tree and records nonzero rc',
  async run(ctx) {
    const controller = new AbortController(), calls: unknown[] = [];
    const child = Object.assign(new EventEmitter(), { pid: 321, stdout: new PassThrough(), stderr: new PassThrough() });
    const start = (() => { queueMicrotask(() => controller.abort()); return child; }) as unknown as Parameters<typeof runArgv>[5];
    const result = await runArgv(['synthetic'], ctx.universeRoot, {}, controller.signal, 100, start,
      (target, options) => terminateTree(target, { ...options, platform: 'win32', taskkill: (pid, force) => {
        calls.push([pid, force]); queueMicrotask(() => child.emit('close', 1)); return { ok: true };
      } }));
    assert.deepEqual(calls, [[321, true]]); assert.equal(result.rc, 1);
    ctx.recorder.event('worker.abort', result);
    return { ok: true };
  },
}, {
  id: 'WIN-PULL-TOKEN-FINALLY', title: 'A throwing argv step removes its owner-only brain token',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const repo = join(ctx.universeRoot, 'source'), bundle = join(ctx.universeRoot, 'input.bundle'), token = join(ctx.universeRoot, 'brain-token');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init'); writeFileSync(join(repo, 'file'), 'source'); git('add', 'file');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'source');
    const head = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/spot/token/' + head, head); git('bundle', 'create', bundle, 'refs/spot/token/' + head);
    // ACL device sees an empty file before any token bytes are written.
    installBrainToken('probe', token, path => assert.equal(readFileSync(path, 'utf8'), ''));
    const { rmSync } = await import('node:fs'); rmSync(token);
    const job = { id: 'token', kind: 'review', head, bundle_url: 'https://relay.invalid/bundle', sha256: bundleHash(bundle),
      brainToken: 'ebt_' + 'a'.repeat(64), steps: [{ argv: null }] } as unknown as Assignment;
    await assert.rejects(runSteps(job, new AbortController().signal, async () => new Response(Bun.file(bundle)),
      { base: 'https://relay.invalid', save: async () => {} },
      { scratch: () => mkdtempSync(join(ctx.universeRoot, 'job-')), tokenPath: () => token }), /Invalid spot step/);
    assert.equal(existsSync(token), false);
    ctx.recorder.event('worker.token-cleanup', { removed: true });
    return { ok: true };
  },
}];
