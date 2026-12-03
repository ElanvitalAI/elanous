// SHELL-WORKER-SESSION (내부 문서 `WORKER-UNIFY` §5 S-A · §6-4):
// Bridges a session shell (ShellRegistry / ShellHandle) = one els tab (ElsCore) =
// one Nexus worker registry row (WorkerRegistryStore · kind='shell').
//
// Invariants:
//   1. Session shell = 1 els tab = 1 Nexus worker (kind='shell', initial state='working').
//   2. A long command (>10s) auto-backgrounding via ShellRegistry stays in the SAME els tab
//      (0 duplicate tabs, 0 duplicate workers, badge stays `[▶ working]`).
//   3. Completion emits exactly ONE `working -> done` (verified exit 0) or `working -> failed`
//      (non-zero, timeout, killed, or unknown exit code — never assumes exit 0 when unknown)
//      watch event in WorkerRegistryStore and ONE completion notification (idempotent).
//   4. The els tab keeps the bounded output buffer after completion so the user can re-attach
//      and inspect scrollback (S-A).
//   5. Refusal boundaries: empty ws/cwd or duplicate shellId binding fails closed; unknown stop
//      returns false with 0 side effects; unregister/dispose settles unsettled workers as failed;
//      store write errors are surfaced via onError.

import type { ElsCore } from '../els/core.js';
import { tabBadge, type TabBadge } from '../els/tab-badge.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerState } from '../worker/contract.js';
import type { ShellRegistry } from './registry.js';
import type { BoundaryEvent, ShellHandle, ShellResult, ShellStatus, Unsubscribe } from './types.js';

/**
 * Options for bridging session `ShellHandle`s to 1 els tab and 1 Nexus `kind='shell'` worker.
 * Each bound `ShellHandle` models a single command execution (1 handle = 1 command = 1 worker):
 * its first terminal signal (`cmd-end`, `completed`, `killed`, or `unregister`) irreversibly settles
 * the worker and emits its single completion transition + notification.
 */
export interface ShellWorkerSessionOpts {
  readonly shellRegistry: ShellRegistry;
  readonly elsCore: ElsCore;
  readonly store: WorkerRegistryStore;
  readonly ws: string;
  readonly cwd: string;
  readonly owner?: string | null;
  readonly now?: () => number;
  readonly stalledAfterMs?: number;
  /** Maximum scrollback bytes retained per tab (tail preserved when exceeded; default 256 KiB). */
  readonly maxOutputBytes?: number;
  /** 'all' (default) binds every handle registered on shellRegistry; 'explicit' binds only handles passed to registerShell(). */
  readonly bindOnRegister?: 'all' | 'explicit';
  readonly onNotification?: (notice: ShellWorkerCompletionNotice) => void;
  readonly onError?: (op: 'register' | 'state' | 'tab', shellId: string, error: Error) => void;
}

export interface ShellWorkerCompletionNotice {
  readonly workerId: string;
  readonly shellId: string;
  readonly paneId: string;
  readonly kind: 'shell';
  readonly state: 'done' | 'failed';
  readonly exitCode: number | null;
  readonly backgrounded: boolean;
  readonly tail: string;
  readonly at: string;
}

export interface ShellWorkerBinding {
  readonly shellId: string;
  readonly workerId: string;
  readonly paneId: string;
  readonly kind: 'shell';
  readonly command: string;
  readonly backgrounded: boolean;
  readonly settled: boolean;
  readonly state: WorkerState;
}

export interface AttachShellOptions {
  readonly command?: string;
  readonly title?: string;
  /** Optional existing els tab paneId to reuse for this session shell (same tab). */
  readonly paneId?: string;
}

interface InternalBinding {
  readonly shellId: string;
  readonly workerId: string;
  readonly paneId: string;
  readonly command: string;
  readonly handle: ShellHandle;
  backgrounded: boolean;
  settled: boolean;
  awaitingResult: boolean;
  exitCode: number | null;
  state: WorkerState;
  lastEventAtMs: number;
  output: string;
  readonly unsubs: Unsubscribe[];
}

export function shellWorkerId(shellId: string): string {
  return `shell-${shellId}`;
}

function tailOf(output: string, maxLines = 5): string {
  const lines = output.split('\n').filter((line) => line.length > 0);
  return lines.slice(-maxLines).join('\n');
}

function appendBounded(current: string, chunk: string, maxBytes: number): string {
  const combined = current + chunk;
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(combined, 'utf8');
  if (buf.byteLength <= maxBytes) return combined;
  const tail = buf.subarray(buf.byteLength - maxBytes);
  let start = 0;
  // Advance past orphaned UTF-8 continuation bytes sliced at the head boundary so multi-byte output stays valid.
  while (start < tail.length && start < 3 && (tail[start]! & 0xc0) === 0x80) {
    start += 1;
  }
  return tail.subarray(start).toString('utf8');
}

function judgeShellResult(res: ShellResult | undefined): { readonly state: 'done' | 'failed'; readonly exitCode: number | null } {
  if (!res || typeof res.exitCode !== 'number' || !Number.isFinite(res.exitCode)) {
    return { state: 'failed', exitCode: null };
  }
  const ok = res.outcome === 'exit' && res.exitCode === 0 && !res.timedOut && !res.interrupted;
  return { state: ok ? 'done' : 'failed', exitCode: res.exitCode };
}

export function createShellWorkerSessionBridge(opts: ShellWorkerSessionOpts) {
  if (!opts.ws.trim()) throw new Error('shell-worker-session: ws is required');
  if (!opts.cwd.trim()) throw new Error('shell-worker-session: cwd is required');

  const now = opts.now ?? (() => Date.now());
  const maxOutputBytes = opts.maxOutputBytes ?? 262_144; // 출처: 내부 문서 `WORKER-UNIFY` §5 S-A (256 KiB scrollback tail cap)
  const bindOnRegister = opts.bindOnRegister ?? 'all';
  const bindings = new Map<string, InternalBinding>();
  const metaQueue = new Map<string, AttachShellOptions>();
  const noticeSubs = new Set<(notice: ShellWorkerCompletionNotice) => void>();
  let disposed = false;
  if (opts.onNotification) noticeSubs.add(opts.onNotification);

  const emitNotice = (notice: ShellWorkerCompletionNotice): void => {
    for (const cb of noticeSubs) {
      try { cb(notice); } catch { /* isolate per-subscriber */ }
    }
  };

  const reportError = (op: 'register' | 'state' | 'tab', shellId: string, error: unknown): void => {
    const err = error instanceof Error ? error : new Error(String(error));
    opts.onError?.(op, shellId, err);
  };

  const settle = (binding: InternalBinding, finalState: 'done' | 'failed', exitCode: number | null): void => {
    if (binding.settled) return;
    const atMs = now();

    // Persist the terminal state transition BEFORE committing settled/emitted notice so transient store write
    // errors leave the binding retryable (never stuck in working with a false completion notice).
    try {
      opts.store.setActualState(binding.workerId, finalState);
    } catch (error) {
      reportError('state', binding.shellId, error);
      return;
    }

    binding.settled = true;
    binding.state = finalState;
    binding.exitCode = exitCode;
    binding.lastEventAtMs = atMs;

    const patchRes = opts.elsCore.patchVirtual(binding.paneId, {
      text: binding.output,
      state: finalState === 'done' ? 'done' : 'exited',
    });
    if (patchRes.exitCode !== 0) {
      reportError('tab', binding.shellId, new Error(patchRes.message));
    }

    emitNotice({
      workerId: binding.workerId,
      shellId: binding.shellId,
      paneId: binding.paneId,
      kind: 'shell',
      state: finalState,
      exitCode,
      backgrounded: binding.backgrounded,
      tail: tailOf(binding.output),
      at: new Date(binding.lastEventAtMs).toISOString(),
    });
  };

  const settleFromResult = (binding: InternalBinding): void => {
    if (binding.settled || binding.awaitingResult) return;
    binding.awaitingResult = true;
    Promise.resolve(binding.handle.result).then(
      (res) => {
        if (binding.settled) return;
        const verdict = judgeShellResult(res);
        settle(binding, verdict.state, verdict.exitCode);
      },
      () => {
        if (binding.settled) return;
        settle(binding, 'failed', null);
      },
    );
  };

  const bindHandle = (handle: ShellHandle, meta: AttachShellOptions = {}): ShellWorkerBinding => {
    if (bindings.has(handle.id)) {
      throw new Error(`shell-worker-session: ${handle.id} is already bound`);
    }
    const command = meta.command ?? `shell:${handle.id}`;
    const title = meta.title ?? command;
    const workerId = shellWorkerId(handle.id);

    let paneId = meta.paneId;
    let openedNewTab = false;
    if (paneId) {
      // Validate target is an existing virtual pane BEFORE registering or mutating scrollback.
      const listed = opts.elsCore.list();
      if (listed.exitCode !== 0) {
        throw new Error(`shell-worker-session: failed to inspect els pane ${paneId}: ${listed.message}`);
      }
      let existingVirtual = false;
      try {
        const parsed = JSON.parse(listed.message) as { panes?: Array<{ pane?: string; kind?: string }> };
        existingVirtual = Boolean(parsed.panes?.some((row) => row.pane === paneId && row.kind === 'harness-child'));
      } catch {
        existingVirtual = false;
      }
      if (!existingVirtual) {
        throw new Error(`shell-worker-session: unknown or non-virtual pane ${paneId}`);
      }
    } else {
      const opened = opts.elsCore.openVirtual({
        ws: opts.ws,
        cwd: opts.cwd,
        title,
        text: `$ ${command}\n`,
      });
      if (opened.exitCode !== 0) {
        throw new Error(`shell-worker-session: failed to open els tab: ${opened.message}`);
      }
      paneId = (JSON.parse(opened.message) as { pane: string }).pane;
      openedNewTab = true;
    }

    try {
      opts.store.registerWorker({
        id: workerId,
        kind: 'shell',
        command,
        goal: title,
        owner: opts.owner ?? undefined,
        paneId,
      });
    } catch (error) {
      if (openedNewTab) {
        const closed = opts.elsCore.closeVirtual(paneId);
        if (closed.exitCode !== 0) {
          reportError('tab', handle.id, new Error(closed.message));
        }
      }
      reportError('register', handle.id, error);
      throw error;
    }

    if (!openedNewTab) {
      const patched = opts.elsCore.patchVirtual(paneId, { title, text: `$ ${command}\n`, state: 'working' });
      if (patched.exitCode !== 0) {
        try {
          opts.store.setActualState(workerId, 'failed');
        } catch (stateErr) {
          reportError('state', handle.id, stateErr);
        }
        throw new Error(`shell-worker-session: failed to patch els pane ${paneId}: ${patched.message}`);
      }
    }

    const binding: InternalBinding = {
      shellId: handle.id,
      workerId,
      paneId,
      command,
      handle,
      backgrounded: handle.status === 'backgrounded',
      settled: false,
      awaitingResult: false,
      exitCode: null,
      state: 'working',
      lastEventAtMs: now(),
      output: `$ ${command}\n`,
      unsubs: [],
    };

    binding.unsubs.push(
      handle.onChunk((chunk) => {
        if (disposed) return;
        binding.output = appendBounded(binding.output, chunk.bytes, maxOutputBytes);
        binding.lastEventAtMs = now();
        const paneState = binding.state === 'done' ? 'done' : binding.state === 'failed' ? 'exited' : 'working';
        const res = opts.elsCore.patchVirtual(binding.paneId, { text: binding.output, state: paneState });
        if (res.exitCode !== 0) reportError('tab', binding.shellId, new Error(res.message));
      }),
    );

    binding.unsubs.push(
      handle.onBoundary((ev: BoundaryEvent) => {
        if (ev.kind !== 'cmd-end') return;
        if (ev.source === 'timeout') {
          settle(binding, 'failed', typeof ev.exitCode === 'number' ? ev.exitCode : null);
          return;
        }
        if (typeof ev.exitCode === 'number' && Number.isFinite(ev.exitCode)) {
          settle(binding, ev.exitCode === 0 ? 'done' : 'failed', ev.exitCode);
          return;
        }
        // Unknown exit code on boundary (e.g. OSC133 D without exit code): never assume 0/done;
        // resolve from authoritative handle.result (or fail closed with exitCode: null).
        settleFromResult(binding);
      }),
    );

    binding.unsubs.push(
      handle.onStatus((status: ShellStatus) => {
        if (status === 'backgrounded') {
          // Stay in the SAME els tab — zero duplicate tab or worker.
          binding.backgrounded = true;
          binding.lastEventAtMs = now();
          const res = opts.elsCore.patchVirtual(binding.paneId, { text: binding.output, state: 'working' });
          if (res.exitCode !== 0) reportError('tab', binding.shellId, new Error(res.message));
          return;
        }
        if (status === 'killed') {
          settle(binding, 'failed', binding.exitCode);
          return;
        }
        if (status === 'completed') {
          if (binding.settled) return;
          if (typeof binding.exitCode === 'number' && Number.isFinite(binding.exitCode)) {
            settle(binding, binding.exitCode === 0 ? 'done' : 'failed', binding.exitCode);
            return;
          }
          settleFromResult(binding);
        }
      }),
    );

    bindings.set(handle.id, binding);
    return toPublic(binding);
  };

  const toPublic = (b: InternalBinding): ShellWorkerBinding => ({
    shellId: b.shellId,
    workerId: b.workerId,
    paneId: b.paneId,
    kind: 'shell',
    command: b.command,
    backgrounded: b.backgrounded,
    settled: b.settled,
    state: b.state,
  });

  const registryUnsub = opts.shellRegistry.subscribe((event) => {
    if (event.kind === 'register') {
      if (bindings.has(event.handle.id)) return;
      const hasExplicitMeta = metaQueue.has(event.handle.id);
      if (bindOnRegister === 'explicit' && !hasExplicitMeta) return;
      const queued = metaQueue.get(event.handle.id);
      metaQueue.delete(event.handle.id);
      try {
        bindHandle(event.handle, queued);
      } catch (error) {
        reportError('register', event.handle.id, error);
      }
      return;
    }
    if (event.kind === 'unregister') {
      const b = bindings.get(event.id);
      if (!b) return;
      if (!b.settled) {
        settle(b, 'failed', b.exitCode);
      }
      for (const unsub of b.unsubs) {
        try { unsub(); } catch { /* ignore */ }
      }
      bindings.delete(event.id);
    }
  });

  return {
    /**
     * Register (or attach an already-registered) single-command `ShellHandle` into `ShellRegistry`
     * and bind it to one els tab + Nexus shell worker (1 handle = 1 command = 1 worker).
     */
    registerShell(handle: ShellHandle, meta: AttachShellOptions = {}): ShellWorkerBinding {
      if (bindings.has(handle.id)) {
        throw new Error(`shell-worker-session: ${handle.id} is already bound`);
      }
      if (opts.shellRegistry.get(handle.id)) {
        const publicBinding = bindHandle(handle, meta);
        const rawBinding = bindings.get(handle.id);
        if (rawBinding && handle.status === 'killed') {
          settle(rawBinding, 'failed', rawBinding.exitCode);
        } else if (rawBinding && handle.status === 'completed') {
          settleFromResult(rawBinding);
        }
        return rawBinding ? toPublic(rawBinding) : publicBinding;
      }
      metaQueue.set(handle.id, meta);
      opts.shellRegistry.register(handle);
      const bound = bindings.get(handle.id);
      if (!bound) {
        metaQueue.delete(handle.id);
        throw new Error(`shell-worker-session: failed to bind ${handle.id}`);
      }
      return toPublic(bound);
    },

    /** Stop a session shell worker through the single stop door (unknown id -> false). */
    stopShellWorker(shellId: string, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): boolean {
      const b = bindings.get(shellId);
      if (!b) return false;
      b.handle.kill(signal);
      settle(b, 'failed', b.exitCode);
      return true;
    },

    /** Compute the live els tab badge for a session shell worker. */
    badgeFor(shellId: string, atMs: number = now()): TabBadge | null {
      const b = bindings.get(shellId);
      if (!b) return null;
      const paneState = b.state === 'done' ? 'done' : b.state === 'failed' ? 'exited' : 'working';
      return tabBadge({ state: paneState, lastEventAtMs: b.lastEventAtMs }, atMs, opts.stalledAfterMs);
    },

    getBinding(shellId: string): ShellWorkerBinding | undefined {
      const b = bindings.get(shellId);
      return b ? toPublic(b) : undefined;
    },

    listBindings(): readonly ShellWorkerBinding[] {
      return [...bindings.values()].map(toPublic);
    },

    onNotification(cb: (notice: ShellWorkerCompletionNotice) => void): Unsubscribe {
      noticeSubs.add(cb);
      return () => { noticeSubs.delete(cb); };
    },

    dispose(): void {
      disposed = true;
      registryUnsub();
      for (const b of bindings.values()) {
        if (!b.settled) {
          settle(b, 'failed', b.exitCode);
        }
        for (const unsub of b.unsubs) {
          try { unsub(); } catch { /* ignore */ }
        }
      }
      bindings.clear();
      metaQueue.clear();
      noticeSubs.clear();
    },
  };
}

export type ShellWorkerSessionBridge = ReturnType<typeof createShellWorkerSessionBridge>;
