// WIN-DOCTOR-STAGING-SWEEP-LOCK — doctor python repair holds <stage>.lock exclusively (Windows FileShare.None / POSIX flock);
// sweep deletes staging residue only after acquiring <stage>.lock exclusively, preserves locked staging with a full-path warning,
// preserves folders without locks, and never judges by PID or run-ID. Drives the real CLI entry (`doctor --onboarding --fix --yes`)
// against isolated fixtures inside ctx.universeRoot. No shadow mode.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cli, machine } from './win-doctor-fix-row-isolation.js';
import type { SimWorldScenario } from '../types.js';

const OWNER_PREFIX = '.elanous-staging-owner-';
const OWNER_CONTENT = 'elanous-windows-python-staging-v1';
const LOCK_MODULE_URL = pathToFileURL(join(import.meta.dir, '../../../platform/windows-uv-lock.ts')).href;

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), 15_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

interface ChildHolder {
  waitLocked(): Promise<void>;
  release(): Promise<number | null>;
  crash(): Promise<number | null>;
}

function spawnLockHolder(stage: string): ChildHolder {
  const script = [
    `import { mkdirSync, writeFileSync } from 'node:fs';`,
    `import { basename, dirname, join } from 'node:path';`,
    `import { lockStage } from ${JSON.stringify(LOCK_MODULE_URL)};`,
    `const stage = process.argv[1];`,
    `mkdirSync(stage, { recursive: true });`,
    `writeFileSync(join(stage, 'held.bin'), 'active');`,
    `writeFileSync(join(dirname(stage), ${JSON.stringify(OWNER_PREFIX)} + basename(stage)), ${JSON.stringify(OWNER_CONTENT)});`,
    `const release = lockStage(stage, true);`,
    `if (!release) process.exit(2);`,
    `process.stdout.write('LOCKED\\n');`,
    `process.stdin.resume();`,
    `process.stdin.on('data', () => { release(); process.exit(0); });`,
    `setTimeout(() => { release(); process.exit(3); }, 60_000);`,
  ].join('\n');

  const child = spawn(process.execPath, ['-e', script, stage], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  const exited = new Promise<number | null>(resolve => {
    child.once('exit', code => resolve(code));
  });
  const locked = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`lock holder timed out: ${err}`)), 15_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.includes('LOCKED')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => { err += chunk.toString('utf8'); });
    child.once('exit', code => {
      if (!out.includes('LOCKED')) {
        clearTimeout(timer);
        reject(new Error(`lock holder exited early (${code}): ${err}`));
      }
    });
  });

  return {
    waitLocked: () => locked,
    release: async () => {
      try { child.stdin?.write('release\n'); child.stdin?.end(); } catch { /* ignore */ }
      return await exited;
    },
    crash: async () => {
      child.kill('SIGKILL');
      return await exited;
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-DOCTOR-STAGING-SWEEP-LOCK',
    title: 'Active doctor python repair holds <stage>.lock exclusively; sweep deletes only after exclusive lock acquisition',
    async run(ctx) {
      const base = ctx.universeRoot || mkdtempSync(join(tmpdir(), 'win-doctor-sweep-lock-'));
      try {
        // 1) Another worker thread holds <stage>.lock via real repair() -> second CLI sweep preserves it with full-path warning,
        //    and cleans up once the worker finishes.
        {
          const root = join(base, 'worker-lock');
          const signal = new Int32Array(new SharedArrayBuffer(4));
          const worker = new Worker(new URL('./win-doctor-row-worker.ts', import.meta.url));
          let stageResolve!: (stage: string) => void;
          let finishResolve!: (code: number) => void;
          let rejectWorker!: (reason: Error) => void;
          let rejectFinish!: (reason: Error) => void;
          const staged = new Promise<string>((resolve, reject) => { stageResolve = resolve; rejectWorker = reject; });
          const finished = new Promise<number>((resolve, reject) => { finishResolve = resolve; rejectFinish = reject; });
          worker.onmessage = event => {
            if (event.data.kind === 'staged') stageResolve(event.data.stage);
            if (event.data.kind === 'finished') finishResolve(event.data.code);
          };
          worker.onerror = event => { const e = new Error(event.message); rejectWorker(e); rejectFinish(e); };
          worker.postMessage({ root, seed: ctx.seed, signal: signal.buffer });
          try {
            const workerStage = await bounded(staged, 'worker staging');
            assert.ok(existsSync(`${workerStage}.lock`), 'active repair must create <stage>.lock');
            const other = machine(root, ctx.seed);
            other.state.lock = false;
            other.state.venvFails = true;
            const res = await cli(other);
            assert.ok(existsSync(workerStage), 'worker-held staging must be preserved');
            assert.ok(existsSync(`${workerStage}.lock`), 'worker-held <stage>.lock must be preserved');
            assert.ok(existsSync(join(workerStage, 'active.bin')), 'worker-held staging contents must be intact');
            assert.ok(res.text.includes(`Skipped locked previous staging residue: ${workerStage}`),
              `expected full-path warning for worker-held stage, got: ${res.text}`);

            Atomics.store(signal, 0, 1);
            Atomics.notify(signal, 0);
            const workerExit = await bounded(finished, 'worker finish');
            assert.equal(workerExit, 1, 'the synthetic uv venv failure remains a failed doctor fix');

            const next = machine(root, ctx.seed);
            next.state.lock = false;
            next.state.venvFails = false;
            await cli(next);
            assert.equal(existsSync(workerStage), false, 'released worker staging must be cleaned up');
            assert.equal(existsSync(`${workerStage}.lock`), false, 'released worker <stage>.lock must be removed');
            ctx.recorder.event('staging.sweep.worker', { preserved: true, warned: true, cleaned: true });
          } finally {
            Atomics.store(signal, 0, 1);
            Atomics.notify(signal, 0);
            await worker.terminate();
          }
        }

        // 2) Separate OS process holds <stage>.lock -> preserved with full-path warning;
        //    once it releases cleanly (leaving folder + .lock), next sweep deletes it.
        {
          const root = join(base, 'process-release');
          const m = machine(root, ctx.seed);
          m.state.lock = false;
          m.state.venvFails = false;
          const parent = dirname(m.venv);
          const procStage = join(parent, '.venv-staging-proc-live');
          const holder = spawnLockHolder(procStage);
          try {
            await holder.waitLocked();
            const during = await cli(m);
            assert.ok(existsSync(procStage), 'process-held staging must be preserved');
            assert.ok(existsSync(`${procStage}.lock`), 'process-held <stage>.lock must be preserved');
            assert.ok(during.text.includes(`Skipped locked previous staging residue: ${procStage}`),
              `expected full-path warning for process-held stage, got: ${during.text}`);

            const code = await holder.release();
            assert.equal(code, 0);
            await cli(m);
            assert.equal(existsSync(procStage), false, 'released process staging must be deleted on next sweep');
            assert.equal(existsSync(`${procStage}.lock`), false, 'released process <stage>.lock must be deleted');
            ctx.recorder.event('staging.sweep.process-release', { preserved: true, warned: true, cleaned: true });
          } finally {
            await holder.crash().catch(() => undefined);
          }
        }

        // 3) Separate OS process crashes (SIGKILL) while holding <stage>.lock -> kernel releases handle;
        //    next sweep acquires lock exclusively and cleans up staging, owner marker, and .lock.
        {
          const root = join(base, 'process-crash');
          const m = machine(root, ctx.seed);
          m.state.lock = false;
          m.state.venvFails = false;
          const parent = dirname(m.venv);
          const crashStage = join(parent, '.venv-staging-proc-crash');
          const holder = spawnLockHolder(crashStage);
          try {
            await holder.waitLocked();
            const whileAlive = await cli(m);
            assert.ok(existsSync(crashStage), 'live crashed-to-be staging must be preserved first');
            assert.ok(whileAlive.text.includes(`Skipped locked previous staging residue: ${crashStage}`));

            await holder.crash();
            assert.ok(existsSync(crashStage), 'crashed process leaves staging on disk before sweep');
            assert.ok(existsSync(`${crashStage}.lock`), 'crashed process leaves <stage>.lock on disk before sweep');

            await cli(m);
            assert.equal(existsSync(crashStage), false, 'crashed staging must be cleaned up on next sweep');
            assert.equal(existsSync(`${crashStage}.lock`), false, 'crashed <stage>.lock must be removed on next sweep');
            assert.equal(existsSync(join(parent, `${OWNER_PREFIX}.venv-staging-proc-crash`)), false,
              'crashed staging owner marker must be removed');
            ctx.recorder.event('staging.sweep.process-crash', { preservedWhileAlive: true, cleanedAfterCrash: true });
          } finally {
            await holder.crash().catch(() => undefined);
          }
        }

        // 4) Folders without locks, unverified ownership, and no PID/run-ID judgments.
        {
          const root = join(base, 'no-lock-and-no-pid');
          const m = machine(root, ctx.seed);
          m.state.lock = false;
          m.state.venvFails = false;
          const parent = dirname(m.venv);
          mkdirSync(parent, { recursive: true });

          // Folder without .lock (even with owner marker) must be preserved.
          const noLock = join(parent, '.venv-staging-nolock');
          mkdirSync(noLock, { recursive: true });
          writeFileSync(join(noLock, 'keep.bin'), 'keep');
          writeFileSync(join(parent, `${OWNER_PREFIX}.venv-staging-nolock`), OWNER_CONTENT);

          // Folder with .lock (unlocked) but no owner marker must be preserved with full-path warning.
          const unowned = join(parent, '.venv-staging-unowned');
          mkdirSync(unowned, { recursive: true });
          writeFileSync(join(unowned, 'keep.bin'), 'keep');
          writeFileSync(`${unowned}.lock`, '');

          // Folder with .lock containing a live PID (process.pid) but unlocked + valid owner marker:
          // must still be swept because sweep judges only by exclusive lock handle, never PID/run-ID.
          const pidIgnored = join(parent, '.venv-staging-pid-ignored');
          mkdirSync(pidIgnored, { recursive: true });
          writeFileSync(join(parent, `${OWNER_PREFIX}.venv-staging-pid-ignored`), OWNER_CONTENT);
          writeFileSync(`${pidIgnored}.lock`, `pid=${process.pid}\nrunId=active-run\n`);

          const res = await cli(m);
          assert.ok(existsSync(noLock) && existsSync(join(noLock, 'keep.bin')), 'folder without .lock must be preserved');
          assert.ok(existsSync(unowned) && existsSync(join(unowned, 'keep.bin')), 'unowned .lock folder must be preserved');
          assert.ok(res.text.includes(`Skipped staging with unverified ownership: ${unowned}`),
            `expected full-path unverified ownership warning, got: ${res.text}`);
          assert.equal(existsSync(pidIgnored), false, 'unlocked staging with live-looking PID text must still be swept');
          assert.equal(existsSync(`${pidIgnored}.lock`), false, 'unlocked .lock with live-looking PID text must be removed');
          ctx.recorder.event('staging.sweep.nolock-and-no-pid', { noLockPreserved: true, unownedPreserved: true, pidIgnoredCleaned: true });
        }

        return { ok: true };
      } finally {
        if (!ctx.universeRoot) rmSync(base, { recursive: true, force: true });
      }
    },
  },
];
