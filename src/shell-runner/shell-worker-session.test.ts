// SHELL-WORKER-SESSION unit & S-A scenario tests (내부 문서 `WORKER-UNIFY` §5 S-A · §6-4).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../els/core.js';
import { startElsServer } from '../els/server.js';
import { emptyJournal, type SpaceJournal } from '../els/space.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createFileCaptureEngine } from './file-engine.js';
import { createShellRegistry } from './registry.js';
import { createShellWorkerSessionBridge, shellWorkerId, type ShellWorkerCompletionNotice } from './shell-worker-session.js';
import type { BoundaryEvent, OutputChunk, ShellHandle, ShellResult, ShellStatus } from './types.js';

function makeFakeShellHandle(id: string, mode: 'inline' | 'vw' = 'inline') {
  let status: ShellStatus = 'running';
  const chunkSubs = new Set<(c: OutputChunk) => void>();
  const boundarySubs = new Set<(ev: BoundaryEvent) => void>();
  const statusSubs = new Set<(s: ShellStatus) => void>();
  const kills: string[] = [];
  let resolveResult!: (r: ShellResult) => void;
  const result = new Promise<ShellResult>((r) => { resolveResult = r; });

  const setStatus = (next: ShellStatus) => {
    if (status === next) return;
    status = next;
    for (const cb of statusSubs) cb(next);
  };

  const handle: ShellHandle = {
    id,
    mode,
    get status() { return status; },
    bookmark: { row: 0, col: 0, ts: 0, bytes: 0 },
    kill: (sig = 'SIGTERM') => {
      kills.push(sig);
      setStatus('killed');
    },
    background: () => {
      if (status !== 'running') return false;
      setStatus('backgrounded');
      return true;
    },
    promote: () => true,
    write: () => {},
    resize: () => {},
    onChunk: (cb) => { chunkSubs.add(cb); return () => { chunkSubs.delete(cb); }; },
    onBoundary: (cb) => { boundarySubs.add(cb); return () => { boundarySubs.delete(cb); }; },
    onStatus: (cb) => { statusSubs.add(cb); return () => { statusSubs.delete(cb); }; },
    result,
  };

  return {
    handle,
    kills,
    pushChunk: (bytes: string, ts: number) => {
      for (const cb of chunkSubs) cb({ stream: 'stdout', bytes, ts });
    },
    finish: (exitCode: number, at: number, source: BoundaryEvent['source'] = 'exit') => {
      for (const cb of boundarySubs) cb({ kind: 'cmd-end', exitCode, source, at });
      setStatus('completed');
      resolveResult({
        exitCode,
        stdout: { text: '' },
        stderr: { text: '' },
        aggregated: { text: '' },
        durationMs: at,
        timedOut: source === 'timeout',
        interrupted: false,
        truncated: false,
        outcome: source === 'timeout' ? 'timeout' : 'exit',
      });
    },
    emitBoundaryWithoutExitCode: (at: number) => {
      for (const cb of boundarySubs) cb({ kind: 'cmd-end', source: 'osc-133', at });
    },
    markCompletedWithoutBoundary: () => {
      setStatus('completed');
    },
    resolveWith: (r: Partial<ShellResult>) => {
      resolveResult({
        stdout: { text: '' },
        stderr: { text: '' },
        aggregated: { text: '' },
        durationMs: 10,
        timedOut: false,
        interrupted: false,
        truncated: false,
        outcome: 'exit',
        ...r,
      });
    },
  };
}

function makeElsTestCore() {
  let journal: SpaceJournal = emptyJournal();
  const core = createElsCore({
    load: () => journal,
    save: (next) => { journal = next; },
    spawn: () => ({} as ElsPty),
    isCwdDirectory: async () => true,
  });
  return { core, getJournal: () => journal };
}

describe('SHELL-WORKER-SESSION · S-A long build + normal & refusal boundaries', () => {
  test('S-A: long build (>10s) auto-backgrounds in the SAME els tab, badge=working, 1 working->done event, 1 notification, full output readable', () => {
    let clockMs = 1_000_000;
    const timers: Array<{ id: number; fireAt: number; cb: () => void; cleared: boolean }> = [];
    let nextTimerId = 1;
    const scheduler = {
      setTimeout: (cb: () => void, ms: number) => {
        const entry = { id: nextTimerId++, fireAt: clockMs + ms, cb, cleared: false };
        timers.push(entry);
        return entry;
      },
      clearTimeout: (t: unknown) => {
        const entry = t as { cleared?: boolean } | null;
        if (entry) entry.cleared = true;
      },
    };
    const advanceTo = (targetMs: number) => {
      clockMs = targetMs;
      for (const t of [...timers]) {
        if (!t.cleared && t.fireAt <= clockMs) {
          t.cleared = true;
          t.cb();
        }
      }
    };

    const shellRegistry = createShellRegistry({
      backgroundAfterMs: 10_000,
      bgTtlMs: 300_000,
      now: () => clockMs,
      scheduler,
    });
    const { core, getJournal } = makeElsTestCore();
    const store = new WorkerRegistryStore(':memory:', () => new Date(clockMs));
    const notices: ShellWorkerCompletionNotice[] = [];
    const bridge = createShellWorkerSessionBridge({
      shellRegistry,
      elsCore: core,
      store,
      ws: 'FED',
      cwd: '/tmp/work',
      owner: 'HAND-BUILD',
      now: () => clockMs,
      onNotification: (n) => notices.push(n),
    });

    try {
      const fake = makeFakeShellHandle('build-1', 'inline');
      const bound = bridge.registerShell(fake.handle, { command: 'bun run build', title: 'build-tab' });
      expect(bound.kind).toBe('shell');
      expect(bound.workerId).toBe(shellWorkerId('build-1'));
      expect(getJournal().tabs).toHaveLength(1);
      expect(store.getWorker(bound.workerId)).toMatchObject({ kind: 'shell', actualState: 'working', paneId: bound.paneId });
      expect(bridge.badgeFor('build-1', clockMs)).toMatchObject({ state: 'working', label: '[▶ working]' });

      // Stream build output and cross the >10s background threshold.
      fake.pushChunk('compiling step 1...\n', clockMs + 3_000);
      advanceTo(clockMs + 11_000);

      // Must continue in the SAME els tab (tab count = 1, same paneId, same workerId, still working).
      const afterBg = bridge.getBinding('build-1');
      expect(afterBg?.backgrounded).toBe(true);
      expect(afterBg?.paneId).toBe(bound.paneId);
      expect(getJournal().tabs).toHaveLength(1);
      expect(store.listWorkers()).toHaveLength(1);
      expect(store.getWorker(bound.workerId)?.actualState).toBe('working');
      expect(bridge.badgeFor('build-1', clockMs)).toMatchObject({ state: 'working', label: '[▶ working]' });

      // Complete build after 25s -> 1 working->done watch event + 1 completion notice.
      fake.pushChunk('build succeeded in 25s\n', clockMs + 14_000);
      clockMs += 14_000;
      fake.finish(0, clockMs);

      // Duplicate boundary or status calls must NOT emit a second notification or event.
      fake.finish(0, clockMs + 500);

      expect(store.getWorker(bound.workerId)?.actualState).toBe('done');
      const stateTransitions = store
        .eventsSince(0)
        .filter((e) => e.workerId === bound.workerId && e.type === 'state')
        .map((e) => `${e.fromState}->${e.toState}`);
      expect(stateTransitions).toEqual(['working->done']);

      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        workerId: bound.workerId,
        shellId: 'build-1',
        paneId: bound.paneId,
        kind: 'shell',
        state: 'done',
        exitCode: 0,
        backgrounded: true,
      });
      expect(notices[0]!.tail).toContain('build succeeded in 25s');

      // User re-attaches / reads full scrollback from the SAME els tab.
      const pane = getJournal().panes.find((p) => p.id === bound.paneId);
      expect(pane?.state).toBe('done');
      expect(pane?.scrollback).toContain('$ bun run build');
      expect(pane?.scrollback).toContain('compiling step 1...');
      expect(pane?.scrollback).toContain('build succeeded in 25s');
    } finally {
      bridge.dispose();
      shellRegistry.dispose();
      store.close();
    }
  });

  test('normal stop door & refusal boundaries: duplicate bind refused, unknown stop=false, empty ws/cwd refused, store failure surfaced', () => {
    const shellRegistry = createShellRegistry();
    const { core, getJournal } = makeElsTestCore();
    const store = new WorkerRegistryStore(':memory:');
    const notices: ShellWorkerCompletionNotice[] = [];
    const errors: Array<{ op: string; shellId: string }> = [];

    expect(() =>
      createShellWorkerSessionBridge({ shellRegistry, elsCore: core, store, ws: '', cwd: '/tmp' }),
    ).toThrow('ws is required');
    expect(() =>
      createShellWorkerSessionBridge({ shellRegistry, elsCore: core, store, ws: 'FED', cwd: '' }),
    ).toThrow('cwd is required');

    const bridge = createShellWorkerSessionBridge({
      shellRegistry,
      elsCore: core,
      store,
      ws: 'FED',
      cwd: '/tmp',
      onNotification: (n) => notices.push(n),
      onError: (op, shellId) => errors.push({ op, shellId }),
    });

    try {
      const fake = makeFakeShellHandle('s-stop', 'inline');
      const bound = bridge.registerShell(fake.handle, { command: 'sleep 999' });

      // Duplicate bind must fail closed without creating a second tab.
      expect(() => bridge.registerShell(fake.handle, { command: 'sleep 999' })).toThrow('already bound');
      expect(getJournal().tabs).toHaveLength(1);

      // Unknown stop returns false with 0 side effects.
      expect(bridge.stopShellWorker('missing-shell')).toBe(false);

      // Single stop door kills handle, records working->failed once, emits 1 notice.
      expect(bridge.stopShellWorker('s-stop', 'SIGTERM')).toBe(true);
      expect(fake.kills).toEqual(['SIGTERM']);
      expect(store.getWorker(bound.workerId)?.actualState).toBe('failed');
      expect(notices).toHaveLength(1);
      expect(notices[0]?.state).toBe('failed');

      // Store failure during state transition is surfaced via onError and must NOT emit a false notice or mark settled.
      const fake2 = makeFakeShellHandle('s-err', 'inline');
      bridge.registerShell(fake2.handle, { command: 'echo hi' });
      store.close();
      fake2.finish(0, Date.now());
      expect(errors.some((e) => e.op === 'state' && e.shellId === 's-err')).toBe(true);
      expect(notices).toHaveLength(1);
      expect(bridge.getBinding('s-err')?.settled).toBe(false);
    } finally {
      bridge.dispose();
      shellRegistry.dispose();
      try { store.close(); } catch { /* already closed */ }
    }
  });

  test('non-zero exit, unknown exit code fail-closed, handle.result resolution, unregister cleanup, scrollback cap', async () => {
    const shellRegistry = createShellRegistry();
    const { core, getJournal } = makeElsTestCore();
    const store = new WorkerRegistryStore(':memory:');
    const notices: ShellWorkerCompletionNotice[] = [];
    const bridge = createShellWorkerSessionBridge({
      shellRegistry,
      elsCore: core,
      store,
      ws: 'FED',
      cwd: '/tmp',
      maxOutputBytes: 64,
      onNotification: (n) => notices.push(n),
    });

    try {
      // 1. Non-zero exit -> failed with exitCode=1.
      const fNonZero = makeFakeShellHandle('s-nonzero', 'inline');
      bridge.registerShell(fNonZero.handle, { command: 'false' });
      fNonZero.finish(1, 100);
      expect(store.getWorker(shellWorkerId('s-nonzero'))?.actualState).toBe('failed');
      expect(notices.at(-1)).toMatchObject({ shellId: 's-nonzero', state: 'failed', exitCode: 1 });

      // 2. cmd-end without exitCode + unknown handle.result -> NEVER assumed 0/done (fail closed: failed, exitCode=null).
      const fUnknown = makeFakeShellHandle('s-unknown', 'inline');
      bridge.registerShell(fUnknown.handle, { command: 'mystery' });
      fUnknown.emitBoundaryWithoutExitCode(200);
      fUnknown.resolveWith({ exitCode: undefined, outcome: 'exit' });
      await Promise.resolve();
      await Promise.resolve();
      expect(store.getWorker(shellWorkerId('s-unknown'))?.actualState).toBe('failed');
      expect(notices.at(-1)).toMatchObject({ shellId: 's-unknown', state: 'failed', exitCode: null });

      // 3. completed without cmd-end boundary -> resolves authoritative exitCode=0 from handle.result.
      const fNoBoundary = makeFakeShellHandle('s-nobound', 'inline');
      const boundNoBoundary = bridge.registerShell(fNoBoundary.handle, { command: 'echo ok' });
      fNoBoundary.pushChunk('x'.repeat(120) + 'TAIL_MARKER\n', 300);
      fNoBoundary.markCompletedWithoutBoundary();
      fNoBoundary.resolveWith({ exitCode: 0, outcome: 'exit' });
      await Promise.resolve();
      await Promise.resolve();
      expect(store.getWorker(boundNoBoundary.workerId)?.actualState).toBe('done');
      expect(notices.at(-1)).toMatchObject({ shellId: 's-nobound', state: 'done', exitCode: 0 });
      const cappedPane = getJournal().panes.find((p) => p.id === boundNoBoundary.paneId);
      expect((cappedPane?.scrollback ?? '').length).toBeLessThanOrEqual(64);
      expect(cappedPane?.scrollback).toContain('TAIL_MARKER');

      // 4. unregister while still running settles as failed (0 orphaned working workers).
      const fUnreg = makeFakeShellHandle('s-unreg', 'inline');
      bridge.registerShell(fUnreg.handle, { command: 'ttl-expire' });
      shellRegistry.unregister('s-unreg');
      expect(store.getWorker(shellWorkerId('s-unreg'))?.actualState).toBe('failed');
      expect(notices.at(-1)).toMatchObject({ shellId: 's-unreg', state: 'failed', exitCode: null });
    } finally {
      bridge.dispose();
      shellRegistry.dispose();
      store.close();
    }
  });

  test('already-registered handle attaches cleanly, late chunks reach tab, and UTF-8 bytes respect cap', () => {
    let journal: SpaceJournal = emptyJournal();
    const patches: Array<{ paneId: string; text?: string; state?: string }> = [];
    const elsCore = createElsCore({
      load: () => journal,
      save: (next) => { journal = next; },
      spawn: () => ({} as ElsPty),
      isCwdDirectory: async () => true,
    });
    const origPatch = elsCore.patchVirtual.bind(elsCore);
    elsCore.patchVirtual = (paneId, patch) => {
      patches.push({ paneId, text: patch.text, state: patch.state });
      return origPatch(paneId, patch);
    };
    const shellRegistry = createShellRegistry();
    const store = new WorkerRegistryStore(':memory:');
    const bridge = createShellWorkerSessionBridge({
      shellRegistry,
      elsCore,
      store,
      ws: 'HQ',
      cwd: '/tmp/test',
      bindOnRegister: 'explicit',
      maxOutputBytes: 12,
    });
    try {
      const fPre = makeFakeShellHandle('pre-reg', 'inline');
      shellRegistry.register(fPre.handle);
      const bound = bridge.registerShell(fPre.handle, { command: 'tail', title: '한글' });
      expect(store.getWorker(bound.workerId)?.actualState).toBe('working');

      fPre.pushChunk('가나다라마바사', 10);
      expect(patches.at(-1)?.text).toBe('라마바사');
      expect(Buffer.byteLength(patches.at(-1)?.text ?? '', 'utf8')).toBe(12);
      expect(patches.at(-1)?.text?.includes('\uFFFD')).toBe(false);

      fPre.finish(0, 20);
      expect(store.getWorker(bound.workerId)?.actualState).toBe('done');
      fPre.pushChunk('끝!', 30);
      expect(patches.at(-1)).toMatchObject({ paneId: bound.paneId, state: 'done' });
      expect(patches.at(-1)?.text).toContain('끝!');
    } finally {
      bridge.dispose();
      shellRegistry.dispose();
      store.close();
    }
  });

  test('dispose settles active worker bindings as failed and detaches ShellRegistry listeners', () => {
    let journal: SpaceJournal = emptyJournal();
    const elsCore = createElsCore({
      load: () => journal,
      save: (next) => { journal = next; },
      spawn: () => ({} as ElsPty),
      isCwdDirectory: async () => true,
    });
    const shellRegistry = createShellRegistry();
    const store = new WorkerRegistryStore(':memory:');
    const notices: ShellWorkerCompletionNotice[] = [];
    const bridge = createShellWorkerSessionBridge({
      shellRegistry,
      elsCore,
      store,
      ws: 'HQ',
      cwd: '/tmp/test',
      onNotification: (n) => notices.push(n),
    });
    try {
      const fake = makeFakeShellHandle('dispose-flight', 'inline');
      const bound = bridge.registerShell(fake.handle, { command: 'bun run build' });
      expect(store.getWorker(bound.workerId)).toMatchObject({ kind: 'shell', actualState: 'working', paneId: bound.paneId });
      bridge.dispose();
      expect(store.getWorker(bound.workerId)?.actualState).toBe('failed');
      expect(notices).toHaveLength(1);
      expect(notices[0]?.state).toBe('failed');

      const afterDispose = makeFakeShellHandle('after-dispose', 'inline');
      shellRegistry.register(afterDispose.handle);
      expect(store.getWorker(shellWorkerId('after-dispose'))).toBeUndefined();
    } finally {
      shellRegistry.dispose();
      store.close();
    }
  });

  test('bindHandle rollback leaves zero orphan tabs on register failure and preserves existing pane scrollback', () => {
    const shellRegistry = createShellRegistry();
    const { core, getJournal } = makeElsTestCore();
    const store = new WorkerRegistryStore(':memory:');
    const existing = JSON.parse(core.openVirtual({
      ws: 'HQ',
      cwd: '/tmp',
      title: 'prior-title',
      text: 'important-prior-scrollback\n',
    }).message) as { pane: string };
    const bridge = createShellWorkerSessionBridge({
      shellRegistry,
      elsCore: core,
      store,
      ws: 'HQ',
      cwd: '/tmp',
    });
    store.close();
    try {
      const tabsBeforeNew = getJournal().tabs.length;
      const failNew = makeFakeShellHandle('fail-new', 'inline');
      expect(() => bridge.registerShell(failNew.handle, { command: 'echo fail-new' })).toThrow();
      expect(getJournal().tabs).toHaveLength(tabsBeforeNew);

      const failReuse = makeFakeShellHandle('fail-reuse', 'inline');
      expect(() => bridge.registerShell(failReuse.handle, { command: 'echo fail-reuse', paneId: existing.pane, title: 'clobber' })).toThrow();
      const keptPane = getJournal().panes.find((p) => p.id === existing.pane);
      expect(keptPane?.title).toBe('prior-title');
      expect(keptPane?.scrollback).toBe('important-prior-scrollback\n');
    } finally {
      bridge.dispose();
      shellRegistry.dispose();
    }
  });

  test('production wiring: startElsServer({ workerLedger }) bridges real FileCaptureEngine ShellHandle to els tab and store', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'els-shell-worker-live-'));
    const store = new WorkerRegistryStore(':memory:');
    const shellRegistry = createShellRegistry();
    const engine = createFileCaptureEngine();
    const started = await startElsServer({
      stateRoot,
      stall: false,
      mailWake: false,
      workerLedger: store,
      shellWorkerSession: { shellRegistry, ws: 'HQ', cwd: stateRoot },
    });
    expect('server' in started).toBe(true);
    if (!('server' in started)) {
      shellRegistry.dispose();
      store.close();
      rmSync(stateRoot, { recursive: true, force: true });
      return;
    }
    try {
      expect(started.shellWorkerSession).toBeDefined();
      const notices: ShellWorkerCompletionNotice[] = [];
      started.shellWorkerSession!.onNotification((n) => notices.push(n));

      const handle = engine.run(
        { command: ['sh', '-c', 'printf real-shell-ok'], cwd: stateRoot, mode: 'inline' },
        { getCwd: () => stateRoot },
      );
      const bound = started.shellWorkerSession!.registerShell(handle, { command: 'sh -c printf' });
      const res = await handle.result;
      await Promise.resolve();
      expect(res.exitCode).toBe(0);
      expect(store.getWorker(bound.workerId)).toMatchObject({ kind: 'shell', actualState: 'done', paneId: bound.paneId });
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ workerId: bound.workerId, state: 'done', exitCode: 0 });
      expect(notices[0]?.tail).toContain('real-shell-ok');
    } finally {
      await started.close();
      shellRegistry.dispose();
      store.close();
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});
