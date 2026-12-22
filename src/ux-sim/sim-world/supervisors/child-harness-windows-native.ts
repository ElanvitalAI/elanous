import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { Writable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { startChildHarnessProcess, type ChildHarnessProcessOps } from '../../../worker/child-harness-process.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { resolvePowerShell } from '../../../platform/win-powershell-child.cjs';
import { pwshRuntimeLock, PWSH_RUNTIME_MARKER } from '../../../platform/win-pwsh-runtime.js';
import type { SimWorldScenario } from '../types.js';

const privateDir = 'C:\\Capsule runtime\\PS7';
const env = { LOCALAPPDATA: 'C:\\Users\\kim\\AppData\\Local', ELANOUS_BUNDLED_PWSH_DIR: privateDir, PROCESSOR_ARCHITECTURE: 'AMD64' };
const exe = win32.join(privateDir, 'pwsh.exe');
const marker = win32.join(privateDir, PWSH_RUNTIME_MARKER);

/** OS adapter fake: a Job owns members even after their immediate parent exits.
 * This models the OS contract; native Add-Type/PInvoke execution is a separate live check. */
function windows(mode: 'done' | 'abort' | 'missing') {
  const members = new Set<string>();
  const signals: unknown[] = [];
  const requests: { argv: string[]; cwd: string }[] = [];
  const lock = pwshRuntimeLock();
  let starts = 0;
  const ops: ChildHarnessProcessOps = {
    platform: 'win32',
    runtime: (parent, options) => resolvePowerShell({ ...parent, ...env }, { ...options, fs: {
      existsSync: file => mode !== 'missing' && file === exe,
      readFileSync: file => {
        if (file !== marker || mode === 'missing') throw new Error('ENOENT');
        return JSON.stringify({ schema: 1, version: lock.version, arch: 'x64', zipSha256: lock.arch.x64.sha256 });
      },
    } }),
    spawn: ((file: string, args: string[], options: { env: Record<string, string>; shell?: boolean }) => {
      starts++;
      assert.equal(file, exe);
      assert.ok(args.includes('-NoProfile') && args.includes('-NonInteractive'));
      assert.ok(args[args.indexOf('-File') + 1]?.endsWith('child-harness-job.ps1'));
      assert.ok(!options.shell);
      if (options.env.TMPDIR) assert.equal(options.env.TEMP, options.env.TMPDIR);
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(), stderr: new EventEmitter(),
        stdin: new Writable({ write(data, _encoding, done) { requests.push(JSON.parse(data.toString())); done(); } }),
        kill(signal: unknown) { signals.push(signal); members.clear(); queueMicrotask(() => child.emit('close', null, 'SIGKILL')); return true; },
      });
      queueMicrotask(() => {
        members.add('owner'); members.add('harness'); members.add('grandchild');
        child.emit('spawn');
        if (mode === 'done') {
          child.stdout.emit('data', Buffer.from('{"stage":"complete","ok":true}'));
          members.clear(); child.emit('close', 0);
        } else members.delete('harness'); // Orphan stays in the Job.
      });
      return child as unknown as ChildProcess;
    }) as ChildHarnessProcessOps['spawn'],
  };
  return { ops, members, requests, signals, starts: () => starts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CHILD-HARNESS-WINDOWS-NATIVE-PROOF', title: 'Private PS7 launch preserves literal Windows paths and arguments',
    async run(ctx) {
      assert.equal(realChildHarnessHost.start, startChildHarnessProcess);
      const os = windows('done');
      const argv = ['C:\\Program Files\\Elanous\\bun.exe', 'C:\\한글 folder\\cell.mjs', '', '"quoted"', '$x; & echo nope', 'trailing\\'];
      const cwd = 'C:\\한글 folder\\capsule space';
      const child = startChildHarnessProcess(argv, cwd, { ...env, TMPDIR: cwd }, os.ops);
      const code = await new Promise(resolve => child.once('close', resolve));
      assert.equal(code, 0);
      assert.deepEqual(os.requests, [{ argv, cwd }]);
      assert.equal(os.members.size, 0);
      ctx.recorder.event('capsule.windows.completed', { code, requests: os.requests, survivors: os.members.size });
      return { ok: true };
    },
  },
  {
    id: 'CHILD-HARNESS-WINDOWS-NATIVE-ABORT', title: 'Fleet abort closes the Job owner and kills reparented grandchildren',
    async run(ctx) {
      const os = windows('abort');
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(repo, { recursive: true });
      const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
      const driver = createChildHarnessFleetDriver({
        git(_cwd, args) {
          if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
          return args[0] === 'rev-parse' ? 'base\n' : '';
        },
        start: (argv, cwd, childEnv) => startChildHarnessProcess(argv, cwd, childEnv, os.ops), rssBytes: () => null,
      }, { salvagePushPolicy: null, afterDone: null, shipToHqPolicy: null, rulesGatePolicy: null });
      const capsule = await driver.spawn({ goal: 'short Windows cell', owner: 'test', params: { repo } }, policy, () => {});
      assert.ok(os.members.has('grandchild') && !os.members.has('harness'));
      await driver.stop(capsule.ref, 'supervisor abort');
      assert.equal(os.members.size, 0);
      assert.deepEqual(os.signals, ['SIGKILL']);
      assert.equal(driver.end(capsule.ref)?.state, 'blocked');
      await driver.cleanup!(capsule.ref, policy);
      ctx.recorder.event('capsule.windows.aborted', { survivors: os.members.size, signals: os.signals });
      return { ok: true };
    },
  },
  {
    id: 'CHILD-HARNESS-WINDOWS-NATIVE-NO-RUNTIME', title: 'Missing private runtime refuses before any uncontained process starts',
    async run(ctx) {
      const os = windows('missing');
      assert.throws(() => startChildHarnessProcess(['bun.exe'], 'C:\\cell', env, os.ops), /private PS7 runtime/);
      assert.equal(os.starts(), 0);
      assert.throws(() => startChildHarnessProcess(['bad\0path'], 'C:\\cell', env, os.ops), /NUL-free/);
      ctx.recorder.event('capsule.windows.refused', { starts: os.starts() });
      return { ok: true };
    },
  },
];
