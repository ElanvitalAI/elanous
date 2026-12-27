// A real two-repository proving-door scene. The headquarters repository has a
// large landing that the server checkout does not. The same local shell runner
// stands in for host-exec, so the bundle, ref, and post-transfer checks are real.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { syncMeasuredMain, runDoor, type Ask } from '../../../kit/grid/green-verify-live.js';
import type { HostExecReceipt, HostExecRequest } from '../../../kit/host-exec/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'MEASURING-SERVER-HAS-TODAYS-MAIN', title: 'a proving door brings the main it asks about to the server', async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'measured-main-real-'));
    try {
      const hq = join(root, 'hq'); mkdirSync(hq, { recursive: true });
      const git = (...args: string[]): string => execFileSync('git', ['-C', hq, ...args], { encoding: 'utf8' }).trim();
      git('init', '-q'); git('config', 'user.name', 'HQ'); git('config', 'user.email', 'hq@example.invalid');
      const commit = (path: string, body: string, subject: string): string => { const file = join(hq, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); git('add', '.'); git('commit', '-qm', subject); const head = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', head); return head; };
      const seed = commit('src/seed.ts', 'export const seed = true;\n', 'seed');
      const parent = commit('src/product.ts', 'export const ready = false;\n', 'parent');
      // Random bytes keep the real bundle above the argument-size limit even with git packing.
      const landing = commit('src/large.bin', randomBytes(320 * 1024).toString('base64'), 'landing'); // not-policy: fixture is larger than the Linux argv limit
      const main = commit('src/after.ts', 'export const after = true;\n', 'main moves after the landing');
      const serverHome = join(root, 'server-home'), server = join(serverHome, 'source/elanous-agent'); mkdirSync(server, { recursive: true });
      const serverGit = (...args: string[]): string => execFileSync('git', ['-C', server, ...args], { encoding: 'utf8' }).trim();
      serverGit('init', '-q'); serverGit('config', 'user.name', 'Server'); serverGit('config', 'user.email', 'server@example.invalid');
      serverGit('fetch', '-q', hq, `${seed}:refs/remotes/origin/main`); serverGit('checkout', '-q', '-b', 'main', seed);
      const proofStarts = { count: 0 }, transfer = { bytes: 0 };
      const execute = (request: HostExecRequest): HostExecReceipt => {
        // Sync calls are real shell commands. The final prove command is observed
        // here to prove that it starts only after the transfer succeeds.
        if (request.command.includes('prove-cell')) { proofStarts.count++; return { status: 'ok', stdout: JSON.stringify({ cell: 'cell', outcome: 'proved' }) + '\n', stderr: '', stdoutTruncated: false } as HostExecReceipt; }
        if (request.stdin !== undefined) transfer.bytes = request.stdin instanceof Uint8Array ? request.stdin.byteLength : Buffer.byteLength(request.stdin);
        const result = spawnSync('/bin/sh', ['-c', request.command], { env: { ...process.env, HOME: serverHome }, input: request.stdin, encoding: 'utf8', timeout: request.timeoutMs });
        return { status: result.status === 0 ? 'ok' : 'command-failed', stdout: result.stdout ?? '', stderr: result.stderr ?? '', stdoutTruncated: false, stderrTruncated: false } as HostExecReceipt;
      };
      const ask = { v: 1, cell: 'cell', main, commit: landing, parent, change: { commit: landing, parent }, scenes: [] } as unknown as Record<string, unknown>;
      const a = { kind: 'prove', host: 'local-server', cells: ['cell'], version: 'test', repo: hq, stampRoot: root, limitMs: 120_000 } as Ask;
      const synced = syncMeasuredMain(a, [ask], execute as never);
      if (!synced.ok) throw new Error(`sync failed: ${JSON.stringify(synced)}`);
      if (synced.missing !== 3) throw new Error(`sync missing count: ${synced.missing}`);
      assert.ok(transfer.bytes > 200 * 1024, `bundle was only ${transfer.bytes} bytes`); // not-policy: regression fixture must cross 200 KiB
      assert.equal(serverGit('rev-parse', '--verify', 'refs/elanous/measured-main^{commit}'), main);
      for (const hash of [main, landing, parent]) assert.equal(serverGit('cat-file', '-e', `${hash}^{commit}`), '');
      const proof = runDoor(a, execute as never, (() => ({ line: { cell: 'cell', outcome: 'proved' }, why: '' })) as never, {
        asks: () => ({ lines: [], asks: [ask], cut: '' }), sync: (door, asks) => syncMeasuredMain(door, asks, execute as never), record: () => [],
      });
      assert.ok(proof.lines.length > 0 && proofStarts.count > 0, 'proof starts after the transfer');

      // A connection that ends while the bundle is arriving leaves the checkout
      // and its measured ref untouched, and the proving command is never opened.
      const cutHome = join(root, 'cut-home'), cutRepo = join(cutHome, 'source/elanous-agent'); mkdirSync(cutRepo, { recursive: true });
      const cutGit = (...args: string[]): string => execFileSync('git', ['-C', cutRepo, ...args], { encoding: 'utf8' }).trim();
      cutGit('init', '-q'); cutGit('config', 'user.name', 'Cut'); cutGit('config', 'user.email', 'cut@example.invalid'); cutGit('fetch', '-q', hq, `${seed}:refs/remotes/origin/main`); cutGit('checkout', '-q', '-b', 'main', seed);
      let cutProofs = 0;
      const cutExecute = (request: HostExecRequest): HostExecReceipt => {
        if (request.command.includes('prove-cell')) { cutProofs++; return { status: 'ok', stdout: '{}\n', stderr: '', stdoutTruncated: false } as HostExecReceipt; }
        const input = request.stdin === undefined ? undefined : request.stdin instanceof Uint8Array ? request.stdin.subarray(0, Math.max(1, Math.floor(request.stdin.byteLength / 2))) : request.stdin.slice(0, Math.max(1, Math.floor(Buffer.byteLength(request.stdin) / 2))); // not-policy: fixture interrupts halfway through the stream
        const result = spawnSync('/bin/sh', ['-c', request.command], { env: { ...process.env, HOME: cutHome }, input, encoding: 'utf8', timeout: request.timeoutMs });
        return { status: result.status === 0 ? 'ok' : 'command-failed', stdout: result.stdout ?? '', stderr: result.stderr ?? '', stdoutTruncated: false, stderrTruncated: false } as HostExecReceipt;
      };
      const cutDoor = runDoor({ ...a, host: 'cut-server' }, cutExecute as never, undefined, { asks: () => ({ lines: [], asks: [ask], cut: '' }), sync: (door, asks) => syncMeasuredMain(door, asks, cutExecute as never), record: () => [] });
      assert.equal(cutProofs, 0); assert.match(cutDoor.cut ?? '', /could not receive today's main/u); assert.throws(() => cutGit('rev-parse', '--verify', 'refs/elanous/measured-main^{commit}'));

      // An unrelated repository has no common origin/main or measured-main base.
      const isolatedHome = join(root, 'isolated-home'), isolated = join(isolatedHome, 'source/elanous-agent'); mkdirSync(isolated, { recursive: true });
      const igit = (...args: string[]): string => execFileSync('git', ['-C', isolated, ...args], { encoding: 'utf8' }).trim();
      igit('init', '-q'); igit('config', 'user.name', 'Other'); igit('config', 'user.email', 'other@example.invalid'); writeFileSync(join(isolated, 'other.txt'), 'unrelated\n'); igit('add', '.'); igit('commit', '-qm', 'unrelated');
      const isolatedExecute = (request: HostExecRequest): HostExecReceipt => { const result = spawnSync('/bin/sh', ['-c', request.command], { env: { ...process.env, HOME: isolatedHome }, input: request.stdin, encoding: 'utf8', timeout: request.timeoutMs }); return { status: result.status === 0 ? 'ok' : 'command-failed', stdout: result.stdout ?? '', stderr: result.stderr ?? '', stdoutTruncated: false, stderrTruncated: false } as HostExecReceipt; };
      const failed = syncMeasuredMain({ ...a, host: 'isolated' }, [ask], isolatedExecute as never);
      assert.equal(failed.ok, false); assert.match((failed as { why: string }).why, /no common main base/u);
      let refusedProofs = 0;
      const refused = runDoor({ ...a, host: 'isolated' }, ((request: HostExecRequest) => { if (request.command.includes('prove-cell')) refusedProofs++; return isolatedExecute(request); }) as never, undefined, {
        asks: () => ({ lines: [], asks: [ask], cut: '' }), sync: (door, asks) => syncMeasuredMain(door, asks, isolatedExecute as never), record: () => [],
      });
      assert.equal(refusedProofs, 0); assert.match(refused.cut ?? '', /could not receive today's main/u);
      ctx.recorder.event('green-grid', { bundleBytes: transfer.bytes, transferred: true, proofStarted: proofStarts.count, noCommonBase: failed.ok === false });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  } },
];
