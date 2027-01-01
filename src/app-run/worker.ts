import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appEnvironment } from './environment.js';
import { noteState } from './state.js';
import { openAppWorkList, type AppWorkList, type WorkItem, type WorkListCounts } from './work-list.js';
import { createAppRunLog, type AppRunLogQuery, type AppRunLogRecord, type AppRunLogStore } from '../nexus/apps/app-run-log.js';
import type { SealedAppSource } from '../nexus/apps/app-source-seal.js';
import type { AppServiceHooks } from '../nexus/apps/app-service-runtime.js';

const ENTRY = /^backend\/[A-Za-z0-9][A-Za-z0-9._/-]*\.tsx?$/;

function inside(root: string, child: string): boolean {
  const path = child.slice(root.length);
  return child.startsWith(root + sep) && !!path;
}

function stopChild(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try { child.kill('SIGTERM'); } catch { /* already gone */ }
}

export interface ProcessWorkStepOptions {
  readonly leaseMs?: number;
  readonly now?: () => number;
  /** Template duplicate check ("already done?"): if true, marks row done without re-running handler. */
  readonly alreadyDone?: (item: WorkItem) => boolean | Promise<boolean>;
}

export type ProcessWorkStepResult =
  | { readonly status: 'empty' }
  | { readonly status: 'done'; readonly item: WorkItem; readonly skippedDuplicate: boolean }
  | { readonly status: 'requeued'; readonly item: WorkItem; readonly error: string }
  | { readonly status: 'failed'; readonly item: WorkItem; readonly error: string };

/** Claim one row at a time, check already-done before running, and mark done or requeue/fail. */
export async function processNextWorkItem(
  workList: AppWorkList,
  workerId: string,
  handler: (item: WorkItem) => Promise<void> | void,
  options: ProcessWorkStepOptions = {},
): Promise<ProcessWorkStepResult> {
  const item = workList.claimNext(workerId, { leaseMs: options.leaseMs, now: options.now?.() });
  if (!item) return { status: 'empty' };

  try {
    if (options.alreadyDone && await options.alreadyDone(item)) {
      workList.markDone(item.id, workerId);
      return { status: 'done', item: workList.get(item.id) ?? item, skippedDuplicate: true };
    }
    await handler(item);
    workList.markDone(item.id, workerId);
    return { status: 'done', item: workList.get(item.id) ?? item, skippedDuplicate: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const next = workList.markFailed(item.id, message, { workerId, now: options.now?.() });
    return {
      status: next === 'failed' ? 'failed' : 'requeued',
      item: workList.get(item.id) ?? item,
      error: message,
    };
  }
}

export interface AppWorkerBinding {
  readonly kind: 'worker';
  readonly pid: number;
  readonly ownerId: string;
  readonly runId: string;
  readonly artifactDigest: string;
  readonly workDbPath: string;
  readonly restarts: number;
  readonly logs: {
    readonly directory: string;
    read(query?: AppRunLogQuery): AppRunLogRecord[];
  };
  counts(): WorkListCounts;
  stop(): Promise<void>;
}

export interface StartAppWorkerInput {
  readonly sealed: SealedAppSource;
  readonly ownerId: string;
  readonly runId: string;
  readonly appSlug: string;
  readonly runtimeRoot: string;
  readonly stateRoot?: string;
  readonly workDbPath?: string;
  readonly leaseMs?: number;
  readonly pollIntervalMs?: number;
  readonly restartDelayMs?: number;
  readonly maxRestarts?: number;
  readonly hooks?: AppServiceHooks;
  readonly stillAuthorized: () => boolean | Promise<boolean>;
  readonly vaultValues?: readonly string[];
  /** Only for isolated non-Darwin test hosts where /usr/bin/sandbox-exec is absent. */
  readonly allowUnsandboxedInTest?: boolean;
}

/**
 * Start a keeper-managed background worker process without a port,
 * using the same closed runtime contract and durable app-owned work list.
 */
export async function startAppWorker(input: StartAppWorkerInput): Promise<AppWorkerBinding> {
  const { sealed } = input;
  const fail = (): never => { throw new Error('app worker refused'); };
  const useSandbox = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
  if (!useSandbox && !input.allowUnsandboxedInTest) fail();
  if (sealed.ownerId !== input.ownerId || sealed.runId !== input.runId || !await input.stillAuthorized()) fail();
  if (!Array.isArray(sealed.runtime.startCommand) || sealed.runtime.startCommand.length !== 2
    || sealed.runtime.startCommand[0] !== 'bun' || typeof sealed.runtime.startCommand[1] !== 'string'
    || !ENTRY.test(sealed.runtime.startCommand[1]) || sealed.runtime.startCommand[1].includes('..')) fail();
  if (sealed.runtime.port !== undefined) fail();

  const root = resolve(sealed.sealPath);
  const entry = resolve(root, sealed.runtime.startCommand[1]);
  if (!inside(root, entry)) fail();
  const stat = lstatSync(entry);
  const receiptRoot = join(root, '.elanous');
  if (!stat.isFile() || stat.isSymbolicLink() || !existsSync(receiptRoot)) fail();
  const receiptRootStat = lstatSync(receiptRoot);
  if (!receiptRootStat.isDirectory() || receiptRootStat.isSymbolicLink()
    || (receiptRootStat.mode & 0o077) !== 0 || process.getuid && receiptRootStat.uid !== process.getuid()) fail();
  const receiptPath = join(receiptRoot, 'seal.json');
  if (!existsSync(receiptPath)) fail();
  const receiptStat = lstatSync(receiptPath);
  if (!receiptStat.isFile() || receiptStat.isSymbolicLink() || receiptStat.nlink !== 1
    || receiptStat.size > 8192 || (receiptStat.mode & 0o077) !== 0) fail();
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
  if (receipt.ownerId !== input.ownerId || receipt.runId !== input.runId || receipt.artifactDigest !== sealed.artifactDigest) fail();

  const runtimeRoot = resolve(input.runtimeRoot);
  const runtimeStat = lstatSync(runtimeRoot);
  if (!runtimeStat.isDirectory() || runtimeStat.isSymbolicLink() || (runtimeStat.mode & 0o077) !== 0
    || realpathSync(runtimeRoot) !== runtimeRoot) fail();

  const lease = join(runtimeRoot, 'worker-' + randomUUID());
  mkdirSync(lease, { mode: 0o700 });
  const leaseIdentity = lstatSync(lease, { bigint: true });
  const data = join(lease, 'data');
  mkdirSync(data, { mode: 0o700 });
  const workDbPath = resolve(input.workDbPath ?? join(data, 'work-list.db'));
  const wrapper = join(lease, 'worker-' + randomUUID() + '.ts');
  const sandboxProfile = join(lease, 'worker.sb');

  const workListModuleUrl = pathToFileURL(resolve(dirname(new URL(import.meta.url).pathname), 'work-list.ts')).href;
  const workerModuleUrl = pathToFileURL(resolve(dirname(new URL(import.meta.url).pathname), 'worker.ts')).href;
  const leaseMs = Math.max(20, Math.floor(input.leaseMs ?? 30_000));
  const pollIntervalMs = Math.max(10, Math.floor(input.pollIntervalMs ?? 50));

  const wrapperBody = `
import { openAppWorkList } from ${JSON.stringify(workListModuleUrl)};
import { processNextWorkItem } from ${JSON.stringify(workerModuleUrl)};
const mod = await import(${JSON.stringify(pathToFileURL(entry).href)});
const handle = mod.default?.work ?? mod.work ?? mod.default?.handle ?? mod.handle;
if (typeof handle !== 'function') throw new Error('missing worker handler');
const alreadyDone = mod.default?.alreadyDone ?? mod.alreadyDone;
const workList = openAppWorkList({
  dbPath: ${JSON.stringify(workDbPath)},
  ownerId: ${JSON.stringify(input.ownerId)},
  appSlug: ${JSON.stringify(input.appSlug)},
  defaultLeaseMs: ${leaseMs},
});
const workerId = 'worker-' + process.pid;
let running = true;
process.on('SIGTERM', () => { running = false; });
while (running) {
  const res = await processNextWorkItem(workList, workerId, handle, {
    leaseMs: ${leaseMs},
    ...(typeof alreadyDone === 'function' ? { alreadyDone } : {}),
  });
  if (res.status === 'empty') {
    await Bun.sleep(${pollIntervalMs});
  }
}
workList.close();
`;

  writeFileSync(wrapper, wrapperBody, { flag: 'wx', mode: 0o600 });
  const bunBinary = realpathSync(process.execPath);

  // Ensure DB exists and is owner-bound before spawning worker or writing sandbox profile
  const inspectorList = openAppWorkList({
    dbPath: workDbPath,
    ownerId: input.ownerId,
    appSlug: input.appSlug,
    defaultLeaseMs: leaseMs,
  });

  if (useSandbox) {
    const sb = '(version 1)(allow default)(deny file-read*)(deny file-write*)(deny network*)'
      + '(deny process-fork)(deny signal)(deny process-info*)(allow process-info* (target self))'
      + '(allow signal (target self))'
      + '(allow file-read* (literal "/"))'
      + `(allow file-read* (literal ${JSON.stringify(bunBinary)}))`
      + `(allow file-read* (subpath ${JSON.stringify(realpathSync(root))}))`
      + `(allow file-read* (subpath ${JSON.stringify(realpathSync(lease))}))`
      + `(allow file-write* (subpath ${JSON.stringify(realpathSync(data))}))`
      + `(allow file-write* (subpath ${JSON.stringify(realpathSync(dirname(workDbPath)))}))`;
    writeFileSync(sandboxProfile, sb + '\n', { flag: 'wx', mode: 0o600 });
  }

  const appLog: AppRunLogStore = createAppRunLog({
    root: data,
    ownerId: input.ownerId,
    runId: input.runId,
    version: sealed.artifactDigest.slice(0, 12),
    secrets: input.vaultValues,
  });

  let extraEnv: Record<string, string> = {};
  try { extraEnv = appEnvironment(input.hooks?.env?.()); } catch { /* ignore */ }

  let stopped = false;
  let restarts = 0;
  let currentChild: ChildProcess | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  const maxRestarts = input.maxRestarts ?? 10;
  const restartDelayMs = Math.max(10, Math.floor(input.restartDelayMs ?? 50));

  const release = () => {
    try {
      const current = lstatSync(lease, { bigint: true });
      if (current.dev === leaseIdentity.dev && current.ino === leaseIdentity.ino) {
        rmSync(lease, { recursive: true });
      }
    } catch { /* ignore */ }
  };

  const spawnWorker = (): ChildProcess => {
    const cmd = useSandbox ? '/usr/bin/sandbox-exec' : bunBinary;
    const args = useSandbox ? ['-f', sandboxProfile, bunBinary, wrapper] : [wrapper];
    const child = spawn(cmd, args, {
      cwd: data,
      env: {
        PATH: '/usr/bin:/bin',
        NODE_ENV: 'production',
        ELANOUS_APP_DATA_DIR: data,
        ELANOUS_WORK_DB_PATH: workDbPath,
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    currentChild = child;
    child.stdout?.on('data', chunk => {
      appLog.append('stdout', chunk);
      input.hooks?.onOutput?.('stdout', chunk);
    });
    child.stderr?.on('data', chunk => {
      appLog.append('stderr', chunk);
      input.hooks?.onOutput?.('stderr', chunk);
    });
    child.once('close', (code, signal) => {
      input.hooks?.onExit?.(code, signal);
      if (stopped) return;
      if (restarts < maxRestarts) {
        restarts += 1;
        if (input.stateRoot) {
          noteState(input.stateRoot, input.appSlug, {
            state: 'restarting',
            observedAt: Date.now(),
            healthPeriodMs: 60_000,
            restartsToday: restarts,
          });
        }
        restartTimer = setTimeout(() => {
          if (!stopped) {
            void Promise.resolve(input.stillAuthorized()).then(ok => {
              if (ok && !stopped) {
                spawnWorker();
                if (input.stateRoot) {
                  const now = Date.now();
                  noteState(input.stateRoot, input.appSlug, {
                    state: 'alive',
                    observedAt: now,
                    healthPeriodMs: 60_000,
                    restartsToday: restarts,
                    lastHealth: { ok: true, at: now },
                  });
                }
              }
            });
          }
        }, restartDelayMs);
      }
    });
    return child;
  };

  const firstChild = spawnWorker();
  if (firstChild.pid === undefined) {
    inspectorList.close();
    appLog.close();
    release();
    fail();
  }
  if (input.stateRoot) {
    const now = Date.now();
    noteState(input.stateRoot, input.appSlug, {
      state: 'alive',
      observedAt: now,
      healthPeriodMs: 60_000,
      aliveSince: now,
      restartsToday: 0,
      lastHealth: { ok: true, at: now },
    });
  }

  return {
    kind: 'worker',
    get pid() { return currentChild?.pid ?? firstChild.pid!; },
    ownerId: input.ownerId,
    runId: input.runId,
    artifactDigest: sealed.artifactDigest,
    workDbPath,
    get restarts() { return restarts; },
    logs: {
      directory: appLog.directory,
      read: query => appLog.read(query),
    },
    counts: () => inspectorList.counts(),
    stop: async () => {
      if (stopped) return;
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      const active = currentChild;
      if (active) {
        stopChild(active);
        await Promise.race([
          new Promise<void>(resolveStop => active.once('close', () => resolveStop())),
          // wait-reason: allow a SIGTERM handler to close the worker before force-killing it.
          Bun.sleep(1_000),
        ]);
        if (active.exitCode === null && active.signalCode === null) active.kill('SIGKILL');
      }
      inspectorList.close();
      appLog.close();
      release();
    },
  };
}
