// RUNSHELL-WORKER-KIND-SCRIPT (0.4.4 P1 · WORKER-UNIFY §6-4) — RunShell script background capsule worker (`kind: 'script'`).
//
// Executes RunShell script commands as a non-blocking background capsule registered in Nexus `WorkerRegistryStore`
// (`kind: 'script'`) and projected as an `els` tab in `UnifiedWorkerRegistry`:
// - spawns strictly through `spawnGateway` (no raw spawn bypass)
// - terminates cleanly via shared `terminateTree`
// - emits neutral `WorkerEvent` lifecycle events (`state`, `output`, `result`) matching `shell` workers identically
// - records structured `turn-life` events proving the main turn is never blocked while the script runs.
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { createUnifiedWorkerRegistry, type UnifiedWorker, type UnifiedWorkerRegistry, type WorkerCompletionOutcome } from '../els/worker-registry.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerEvent, WorkerState } from '../worker/contract.js';
import { spawnGateway, type RunShellGatewayGrant, type SpawnFunction } from './spawn-gateway.js';
import { terminateTree } from './terminate-tree.js';
import type { SignedRecipeEnvelope } from '../skills/tools/run-shell-signed-recipe.js';

export interface ScriptWorkerTurnLifeEntry {
  readonly at: string;
  readonly workerId: string;
  readonly phase: 'script-spawned' | 'main-turn-unblocked' | 'script-observed' | 'script-stop-requested' | 'script-done' | 'script-failed';
  readonly state: WorkerState;
  readonly detail?: string;
}

export interface ScriptWorkerEventRecord {
  readonly seq: number;
  readonly ts: string;
  readonly workerId: string;
  readonly paneId: string;
  readonly kind: 'script';
  readonly event: WorkerEvent;
}

export interface ScriptWorkerObservation {
  readonly workerId: string;
  readonly paneId: string;
  readonly kind: 'script';
  readonly state: WorkerState;
  readonly pid: number | null;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly events: readonly ScriptWorkerEventRecord[];
  readonly turnLife: readonly ScriptWorkerTurnLifeEntry[];
}

export interface StartScriptWorkerOpts {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd: string;
  readonly title?: string;
  readonly host?: string;
  readonly parent?: string;
  readonly owner?: string;
  readonly workerId?: string;
  readonly registry?: WorkerRegistryStore;
  readonly elsRegistry?: UnifiedWorkerRegistry;
  readonly grant?: RunShellGatewayGrant;
  readonly recipe?: SignedRecipeEnvelope;
  readonly spawnFn?: SpawnFunction;
  readonly now?: () => Date;
  readonly onEvent?: (record: ScriptWorkerEventRecord) => void;
  readonly onTurnLife?: (entry: ScriptWorkerTurnLifeEntry) => void;
}

export interface ScriptWorkerHandle {
  readonly workerId: string;
  readonly paneId: string;
  readonly kind: 'script';
  observe(): ScriptWorkerObservation;
  stop(reason?: string): Promise<void>;
  wait(): Promise<ScriptWorkerObservation>;
}

const maxCapturedChars = 64 * 1024;

/**
 * Start a RunShell script as a background `kind: 'script'` capsule worker.
 * Returns immediately so the caller's main turn is never blocked; lifecycle transitions
 * emit `WorkerEvent` frames identical in shape to `shell` workers and project as an `els` tab.
 */
export function startScriptWorker(opts: StartScriptWorkerOpts): ScriptWorkerHandle {
  const nowFn = opts.now ?? (() => new Date());
  const workerId = opts.workerId ?? `script-${randomUUID().slice(0, 8)}`;
  const paneId = `els-tab:${workerId}`;
  const args = opts.args ?? [];
  const host = opts.host ?? 'local';
  const title = opts.title ?? `[script] ${opts.command}${args.length ? ` ${args.join(' ')}` : ''}`.slice(0, 80);

  let state: WorkerState = 'working';
  let exitCode: number | null = null;
  let stdout = '';
  let stderr = '';
  let seq = 0;
  let settled = false;
  let stopRequested = false;
  let completeCb: ((outcome: WorkerCompletionOutcome, reason: string | null) => void) | null = null;
  const events: ScriptWorkerEventRecord[] = [];
  const turnLife: ScriptWorkerTurnLifeEntry[] = [];

  const recordTurnLife = (phase: ScriptWorkerTurnLifeEntry['phase'], detail?: string): void => {
    const entry: ScriptWorkerTurnLifeEntry = {
      at: nowFn().toISOString(),
      workerId,
      phase,
      state,
      ...(detail ? { detail } : {}),
    };
    turnLife.push(entry);
    opts.onTurnLife?.(entry);
  };

  const emitEvent = (event: WorkerEvent): void => {
    seq += 1;
    const rec: ScriptWorkerEventRecord = {
      seq,
      ts: nowFn().toISOString(),
      workerId,
      paneId,
      kind: 'script',
      event,
    };
    events.push(rec);
    opts.onEvent?.(rec);
  };

  // Register in Nexus WorkerRegistryStore (kind='script') when supplied.
  let generation: number | undefined;
  if (opts.registry) {
    if (!opts.registry.getHost(host)) opts.registry.upsertHost({ name: host });
    generation = opts.registry.registerWorker({
      id: workerId,
      kind: 'script',
      command: [opts.command, ...args].join(' '),
      host,
      ...(opts.parent ? { parent: opts.parent } : {}),
      ...(opts.owner ? { owner: opts.owner } : {}),
      paneId,
      eventId: `spawn:${workerId}`,
    }).generation;
  }

  let child: ChildProcess;
  try {
    child = spawnGateway(
      opts.command,
      args,
      { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' },
      opts.spawnFn,
      opts.grant,
      opts.recipe,
    );
  } catch (err) {
    state = 'failed';
    const msg = err instanceof Error ? err.message : String(err);
    emitEvent({ kind: 'state', state: 'failed', message: msg });
    emitEvent({ kind: 'result', ok: false, summary: msg });
    if (opts.registry) opts.registry.setActualState(workerId, 'failed');
    recordTurnLife('script-failed', msg);
    throw err;
  }

  // A registry write failure must not orphan the already spawned process.
  if (child.pid && generation !== undefined) {
    try { opts.registry?.recordWorkerPid(workerId, generation, child.pid); }
    catch (error) { emitEvent({ kind: 'state', state: 'working', message: `PID registration failed: ${String(error)}` }); }
  }
  emitEvent({ kind: 'state', state: 'working', message: title });
  recordTurnLife('script-spawned', `pid=${child.pid ?? 'none'}`);

  // Project as an `els` tab in UnifiedWorkerRegistry.
  const elsReg = opts.elsRegistry ?? createUnifiedWorkerRegistry({ now: nowFn });
  const tabWorker: UnifiedWorker = {
    id: paneId,
    kind: 'script',
    title,
    host,
    place: { runtime: 'process', host },
    get state() { return state; },
    stop: (reason) => { void stopWorker(reason ?? 'stopped-by-els'); },
    onCompletion: (cb) => {
      completeCb = cb;
      return { dispose: () => { completeCb = null; } };
    },
  };
  elsReg.register(tabWorker);

  let resolveWait!: (obs: ScriptWorkerObservation) => void;
  const donePromise = new Promise<ScriptWorkerObservation>((resolve) => { resolveWait = resolve; });

  const buildObservation = (): ScriptWorkerObservation => ({
    workerId,
    paneId,
    kind: 'script',
    state,
    pid: child.pid ?? null,
    exitCode,
    stdout,
    stderr,
    events: [...events],
    turnLife: [...turnLife],
  });

  const finalize = (nextState: 'done' | 'failed', code: number | null, summary: string, reason: string | null): void => {
    if (settled) return;
    settled = true;
    state = nextState;
    exitCode = code;
    emitEvent({ kind: 'state', state: nextState, message: summary });
    emitEvent({ kind: 'result', ok: nextState === 'done', summary });
    if (opts.registry) {
      try { opts.registry.setActualState(workerId, nextState); } catch { /* ignore if deleted */ }
    }
    completeCb?.(nextState, reason);
    recordTurnLife(nextState === 'done' ? 'script-done' : 'script-failed', summary);
    resolveWait(buildObservation());
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    stdout = `${stdout}${text}`.slice(-maxCapturedChars);
    if (text.length > 0) emitEvent({ kind: 'output', stream: 'stdout', text });
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    stderr = `${stderr}${text}`.slice(-maxCapturedChars);
    if (text.length > 0) emitEvent({ kind: 'output', stream: 'stderr', text });
  });

  child.on('error', (err) => {
    finalize('failed', 1, err.message, err.message);
  });

  child.on('close', (code, signal) => {
    if (stopRequested) {
      finalize('failed', code ?? 143, `stopped (${signal ?? 'SIGTERM'})`, 'stopped');
    } else if (code === 0) {
      finalize('done', 0, stdout.trim().slice(-200) || 'exit 0', null);
    } else {
      const msg = stderr.trim().slice(-200) || `exit ${code ?? 1}`;
      finalize('failed', code ?? 1, msg, msg);
    }
  });

  const stopWorker = async (reason = 'stop-requested'): Promise<void> => {
    if (settled) return;
    stopRequested = true;
    recordTurnLife('script-stop-requested', reason);
    try {
      await terminateTree(child, { group: process.platform !== 'win32', graceMs: 250, pidFallback: true });
    } catch { /* best-effort */ }
    if (!settled) finalize('failed', 143, `stopped: ${reason}`, reason);
  };

  // Non-blocking return: main turn immediately unblocks while the script executes in background.
  recordTurnLife('main-turn-unblocked', 'capsule-running-in-background');

  return {
    workerId,
    paneId,
    kind: 'script',
    observe: () => {
      recordTurnLife('script-observed', `state=${state}`);
      return buildObservation();
    },
    stop: stopWorker,
    wait: () => donePromise,
  };
}
