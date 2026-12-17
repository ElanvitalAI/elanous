// ELS-WORKER-LEDGER-LIVE — the live els reporter on a real WorkerRegistryStore (literal expectations, no product constants).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { reportWorkerSpawned } from '../nexus/worker-registry/els-report.js';
import { cachedOfflineHostProbe, contractStateOfPane, createLiveElsWorkerReporter, createServeElsWorkerReporter, livePaneFacts, loadElsWorkerLedgerPolicy } from './worker-ledger-live.js';
import { startElsServer } from './server.js';
import { elsJournalPath, saveJournal } from './journal.js';
import { emptyJournal, type SpaceJournal } from './space.js';

const T0 = Date.parse('2026-12-02T09:00:00.000Z');
const oneMinute = 60_000;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function setup(journalIds: string[] = []) {
  let clock = T0;
  const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
  const ids = new Set(journalIds);
  const reporter = createLiveElsWorkerReporter(store, {
    policy: { terminalKeepMinutes: 60, terminalKeepMs: 60 * oneMinute, sameStateRewriteMinutes: 5, sameStateRewriteMs: 5 * oneMinute, busyTimeoutMs: 250, hostProbeTtlMs: 60_000 },
    now: () => clock,
    journalPaneIds: () => ids,
  });
  return { store, reporter, ids, advance: (ms: number) => { clock += ms; } };
}
const count = (store: WorkerRegistryStore, type: string, workerId: string) => store.eventsSince(0).filter((e) => e.type === type && e.workerId === workerId).length;

describe('ELS-WORKER-LEDGER-LIVE reporter', () => {
  test('spawn registers one pane-agent row; a child pane links its parent', () => {
    const { store, reporter } = setup(['p-seat', 'p-child']);
    expect(reporter.reportSpawn({ paneId: 'p-seat', eventId: null, kind: 'pane-agent', goal: 'TC', host: null, owner: 'TC' })).toBe('worker-p-seat');
    reporter.reportSpawn({ paneId: 'p-child', eventId: null, kind: 'pane-agent', goal: 'child', host: null, owner: 'TC', parentPane: 'p-seat' });
    expect(store.getWorker('worker-p-child')?.parent).toBe('worker-p-seat');
    expect(store.getWorker('worker-p-seat')?.actualState).toBe('working');
    // a second spawn report of the same pane is not a second registration
    reporter.reportSpawn({ paneId: 'p-seat', eventId: null, kind: 'pane-agent', goal: 'TC', host: null, owner: 'TC' });
    expect(count(store, 'registered', 'worker-p-seat')).toBe(1);
  });

  test('a repeated state is rewritten only after 5 minutes; a changed state is written at once', () => {
    const { store, reporter, advance } = setup(['p1']);
    reporter.reportSpawn({ paneId: 'p1', eventId: null, kind: 'pane-agent', goal: 'g', host: null, owner: null });
    reporter.reportState({ paneId: 'p1', eventId: 's:1', state: 'working' });
    advance(4 * oneMinute);
    reporter.reportState({ paneId: 'p1', eventId: 's:2', state: 'working' });
    expect(count(store, 'state', 'worker-p1')).toBe(0);
    advance(2 * oneMinute);
    reporter.reportState({ paneId: 'p1', eventId: 's:3', state: 'working' });
    expect(count(store, 'state', 'worker-p1')).toBe(1);
    reporter.reportState({ paneId: 'p1', eventId: 's:4', state: 'needs-approval' });
    expect(store.getWorker('worker-p1')?.actualState).toBe('needs-approval');
    expect(count(store, 'state', 'worker-p1')).toBe(2);
    expect(() => reporter.reportState({ paneId: 'p1', eventId: 's:5', state: 'busy' })).toThrow('bad worker state');
  });

  test('reconcile registers journal panes, closes rows of vanished panes, leaves foreign rows alone', () => {
    const { store, reporter } = setup(['a1', 'b1']);
    reportWorkerSpawned(store, { paneId: 'gone-1', eventId: null, kind: 'pane-agent', goal: 'old', host: null, owner: null });
    store.registerWorker({ id: 'scale:judge-butler:X@1', kind: 'inline-agent', paneId: 'els-tab:cap-1' });
    const r = reporter.reconcile([
      { paneId: 'a1', kind: 'pane-agent', title: 'HAND-1', host: null, owner: 'HAND-1', parentPane: null, paneState: 'working' },
      { paneId: 'b1', kind: 'pane-agent', title: 'HAND-2', host: null, owner: 'HAND-2', parentPane: null, paneState: 'blocked' },
    ]);
    expect(r.registered).toBe(2);
    expect(r).toEqual({ registered: 2, closed: 1, swept: 0, refused: 0 });
    expect(store.getWorker('worker-b1')?.actualState).toBe('needs-approval');
    expect(store.getWorker('worker-gone-1')?.actualState).toBe('done');
    expect(store.getWorker('scale:judge-butler:X@1')?.actualState).toBe('working');
    // a second start registers nothing new
    expect(reporter.reconcile([
      { paneId: 'a1', kind: 'pane-agent', title: 'HAND-1', host: null, owner: 'HAND-1', parentPane: null, paneState: 'working' },
      { paneId: 'b1', kind: 'pane-agent', title: 'HAND-2', host: null, owner: 'HAND-2', parentPane: null, paneState: 'blocked' },
    ])).toEqual({ registered: 0, closed: 0, swept: 0, refused: 0 });
  });

  test('a pane spawned while a remote probe is pending stays working', async () => {
    const { store, ids } = setup(['remote']);
    const reporter = createServeElsWorkerReporter(store, {
      now: () => T0,
      journalPaneIds: () => ids,
      probeHost: async () => ({ offline: true }),
    });
    const pending = reporter.reconcile([
      { paneId: 'remote', kind: 'pane-agent', title: 'remote', host: 'hq-down', owner: null, parentPane: null, paneState: 'working' },
    ]);
    ids.add('new');
    reporter.reportSpawn({ paneId: 'new', eventId: null, kind: 'pane-agent', goal: 'new', host: null, owner: null });
    expect(await pending).toEqual({ registered: 0, closed: 0, swept: 0, refused: 1 });
    expect(store.getWorker('worker-new')?.actualState).toBe('working');
    store.close();
  });

  test('a pane removed during a probe is never registered and its existing row closes', async () => {
    const { store, ids } = setup(['gone', 'unregistered', 'remote']);
    const reporter = createServeElsWorkerReporter(store, {
      now: () => T0,
      journalPaneIds: () => ids,
      probeHost: async () => ({ offline: false }),
    });
    reporter.reportSpawn({ paneId: 'gone', eventId: null, kind: 'pane-agent', goal: 'job', host: null, owner: null });
    const pending = reporter.reconcile([
      { paneId: 'gone', kind: 'pane-agent', title: 'job', host: null, owner: null, parentPane: null, paneState: 'working' },
      { paneId: 'unregistered', kind: 'pane-agent', title: 'job', host: null, owner: null, parentPane: null, paneState: 'working' },
      { paneId: 'remote', kind: 'pane-agent', title: 'remote', host: 'hq-up', owner: null, parentPane: null, paneState: 'working' },
    ]);
    ids.clear();
    expect(await pending).toEqual({ registered: 0, closed: 1, swept: 0, refused: 0 });
    expect(store.getWorker('worker-unregistered')).toBeUndefined();
    expect(store.getWorker('worker-gone')?.actualState).toBe('done');
    store.close();
  });

  test('reconcile keeps a failed outcome and skips a pane whose host the registry does not know', () => {
    const { store, reporter } = setup(['f1', 'r1']);
    reporter.reportSpawn({ paneId: 'f1', eventId: null, kind: 'pane-agent', goal: 'f', host: null, owner: null });
    reporter.reportState({ paneId: 'f1', eventId: null, state: 'failed' });
    const r = reporter.reconcile([
      { paneId: 'f1', kind: 'pane-agent', title: 'f', host: null, owner: null, parentPane: null, paneState: 'exited' },
      { paneId: 'r1', kind: 'pane-agent', title: 'r', host: 'nohost-9', owner: null, parentPane: null, paneState: 'working' },
    ]);
    expect(r).toEqual({ registered: 0, closed: 0, swept: 0, refused: 1 });
    expect(store.getWorker('worker-f1')?.actualState).toBe('failed');
    expect(store.getWorker('worker-r1')).toBeUndefined();
  });

  test('terminal rows of panes gone from the journal leave after 60 minutes with one stopped event; journal panes stay', () => {
    const { store, reporter, ids, advance } = setup(['keep-1', 'gone-2']);
    reporter.reportSpawn({ paneId: 'keep-1', eventId: null, kind: 'pane-agent', goal: 'k', host: null, owner: null });
    reporter.reportSpawn({ paneId: 'gone-2', eventId: null, kind: 'pane-agent', goal: 'g', host: null, owner: null });
    reporter.reportState({ paneId: 'keep-1', eventId: null, state: 'done' });
    reporter.reportState({ paneId: 'gone-2', eventId: null, state: 'failed' });
    ids.delete('gone-2');
    advance(59 * oneMinute);
    expect(reporter.sweepTerminal()).toBe(0);
    advance(2 * oneMinute);
    ids.add('new-3');
    reporter.reportSpawn({ paneId: 'new-3', eventId: null, kind: 'pane-agent', goal: 'n', host: null, owner: null });
    expect(store.getWorker('worker-gone-2')).toBeUndefined();
    expect(count(store, 'stopped', 'worker-gone-2')).toBe(1);
    expect(store.getWorker('worker-keep-1')?.actualState).toBe('done');
    expect(store.listWorkers().map((w) => w.id)).toEqual(['worker-keep-1', 'worker-new-3']);
  });
});

describe('ELS-WORKER-LEDGER-LIVE policy and journal facts', () => {
  test('the repo policy reads 60 and 5 minutes; a missing file falls back to the same code defaults', () => {
    expect(loadElsWorkerLedgerPolicy()).toEqual({ terminalKeepMinutes: 60, terminalKeepMs: 3_600_000, sameStateRewriteMinutes: 5, sameStateRewriteMs: 300_000, busyTimeoutMs: 250, hostProbeTtlMs: 60_000 });
    const dir = mkdtempSync(join(tmpdir(), 'els-ledger-policy-'));
    dirs.push(dir);
    expect(loadElsWorkerLedgerPolicy(join(dir, 'none.yaml')).terminalKeepMs).toBe(3_600_000);
    writeFileSync(join(dir, 'p.yaml'), 'terminal_keep_minutes: 2\nsame_state_rewrite_minutes: -1\n');
    expect(loadElsWorkerLedgerPolicy(join(dir, 'p.yaml'))).toEqual({ terminalKeepMinutes: 2, terminalKeepMs: 120_000, sameStateRewriteMinutes: 5, sameStateRewriteMs: 300_000, busyTimeoutMs: 250, hostProbeTtlMs: 60_000 });
  });

  test('journal → pty pane facts with host, owner, pod kind and parent', () => {
    const base = emptyJournal();
    const journal = {
      ...base,
      workspaces: [{ id: 'w1', name: 'HQ', rootCwd: '/', purpose: '', host: 'local' }, { id: 'w2', name: 'R', rootCwd: '/', purpose: '', host: 'msb1' }],
      tabs: [{ id: 't1', workspaceId: 'w1', label: 'a', focusPaneId: 'p1' }, { id: 't2', workspaceId: 'w2', label: 'b', focusPaneId: 'p2' }],
      panes: [
        { id: 'p1', tabId: 't1', kind: 'pty', title: 'OP', cwd: '/', command: ['eln'], state: 'idle', restore: 'cwd', ptyId: 'x', scrollback: '', ownerSeat: 'OP' },
        { id: 'p2', tabId: 't2', kind: 'pty', title: 'job', cwd: '/', command: ['kubectl'], state: 'exited', restore: 'cwd', ptyId: 'y', scrollback: '', parentPane: 'p1', place: { host: 'msb1', runtime: 'pod' } },
      ],
    } as unknown as SpaceJournal;
    expect(livePaneFacts(journal)).toEqual([
      { paneId: 'p1', kind: 'pane-agent', title: 'OP', host: null, owner: 'OP', parentPane: null, paneState: 'idle' },
      { paneId: 'p2', kind: 'cli', title: 'job', host: 'msb1', owner: null, parentPane: 'p1', paneState: 'exited' },
    ]);
    expect(['working', 'idle', 'blocked', 'done', 'exited'].map(contractStateOfPane)).toEqual(['working', 'idle', 'needs-approval', 'done', 'done']);
  });

  test('reconcile uses the default offline TTL for an older policy and still registers a live host', async () => {
    let clock = T0;
    const calls: string[] = [];
    const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
    const reporter = createLiveElsWorkerReporter(store, {
      policy: { terminalKeepMinutes: 60, terminalKeepMs: 60 * oneMinute, sameStateRewriteMinutes: 5, sameStateRewriteMs: 5 * oneMinute, busyTimeoutMs: 250 },
      now: () => clock,
      journalPaneIds: () => new Set(['live-1', 'down-1']),
      probeHost: async (host) => { calls.push(`${host}@${clock}`); return { offline: host === 'hq-down' }; },
    });
    const panes = [
      { paneId: 'live-1', kind: 'pane-agent' as const, title: 'local-remote', host: null, owner: null, parentPane: null, paneState: 'working' },
      { paneId: 'down-1', kind: 'pane-agent' as const, title: 'hq', host: 'hq-down', owner: null, parentPane: null, paneState: 'working' },
    ];
    expect(await reporter.reconcile(panes)).toEqual({ registered: 1, closed: 0, swept: 0, refused: 1 });
    expect(store.getWorker('worker-live-1')?.actualState).toBe('working');
    expect(store.getWorker('worker-down-1')).toBeUndefined();
    clock = T0 + 59_000;
    await reporter.reconcile(panes);
    expect(calls.filter((c) => c.startsWith('hq-down@'))).toEqual([`hq-down@${T0}`]);
    expect(calls).toEqual([`hq-down@${T0}`]);
    clock = T0 + 60_000;
    await reporter.reconcile(panes);
    expect(calls.filter((c) => c.startsWith('hq-down@'))).toEqual([`hq-down@${T0}`, `hq-down@${T0 + 60_000}`]);
  });

  test('a cached offline host is not probed again within the TTL', async () => {
    let clock = T0;
    const calls: string[] = [];
    const probe = cachedOfflineHostProbe(async (host) => {
      calls.push(`${host}@${clock}`);
      return { offline: host === 'hq-down' };
    }, 60_000, () => clock);
    expect(await probe('hq-down')).toEqual({ offline: true });
    expect(await probe('msb1')).toEqual({ offline: false });
    clock = T0 + 59_000;
    expect(await probe('hq-down')).toEqual({ offline: true });
    expect(await probe('msb1')).toEqual({ offline: false });
    expect(calls.filter((c) => c.startsWith('hq-down@'))).toEqual([`hq-down@${T0}`]);
    expect(calls.filter((c) => c.startsWith('msb1@'))).toEqual([`msb1@${T0}`, `msb1@${T0 + 59_000}`]);
    clock = T0 + 60_000;
    expect(await probe('hq-down')).toEqual({ offline: true });
    expect(calls.filter((c) => c.startsWith('hq-down@'))).toEqual([`hq-down@${T0}`, `hq-down@${T0 + 60_000}`]);
  });
  test('a slow offline probe holds the host for the full TTL from when it answered', async () => {
    // 출처: #44149 review must slow-offline-probe-ttl — the TTL starts at completion, not at probe start.
    let clock = T0;
    const calls: number[] = [];
    const probe = cachedOfflineHostProbe(async () => {
      calls.push(clock);
      clock += 90_000; // the ssh took 90 s to call the host offline
      return { offline: true };
    }, 60_000, () => clock);
    expect(await probe('hq-down')).toEqual({ offline: true });
    clock += 1_000; // right after the offline answer
    expect(await probe('hq-down')).toEqual({ offline: true });
    expect(calls).toEqual([T0]);
    clock = T0 + 90_000 + 60_000; // TTL ends 60 s after the answer
    await probe('hq-down');
    expect(calls).toEqual([T0, T0 + 150_000]);
  });

  test('the els serve reporter wires a remote probe into one instance and re-probes only after the TTL', async () => {
    // 출처: #44149 review must serve-remote-probe-wiring — server.ts builds its reporter with createServeElsWorkerReporter.
    let clock = T0;
    const calls: number[] = [];
    const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
    const reporter = createServeElsWorkerReporter(store, {
      policy: { terminalKeepMinutes: 60, terminalKeepMs: 60 * oneMinute, sameStateRewriteMinutes: 5, sameStateRewriteMs: 5 * oneMinute, busyTimeoutMs: 250, hostProbeTtlMs: 60_000 },
      now: () => clock,
      journalPaneIds: () => new Set(['down-1']),
      probeHost: async () => { calls.push(clock); return { offline: true }; },
    });
    const panes = [{ paneId: 'down-1', kind: 'pane-agent' as const, title: 'hq', host: 'hq-down', owner: null, parentPane: null, paneState: 'working' }];
    expect(await reporter.reconcile(panes)).toMatchObject({ refused: 1 });
    clock = T0 + 59_000;
    await reporter.reconcile(panes);
    expect(calls).toEqual([T0]);
    clock = T0 + 60_000;
    await reporter.reconcile(panes);
    expect(calls).toEqual([T0, T0 + 60_000]);
  });
});

describe('ELS-LS-HQ-CACHE-1 els serve reconcile', () => {
  test('one running server re-reconciles on its reap tick through the same reporter: no re-probe inside the TTL, one after it', async () => {
    // 출처: #44149 review r2 must — the server reconciled once at start, so TTL before/after re-probing never happened.
    const stateRoot = mkdtempSync('/tmp/els-ls-hq-cache-');
    dirs.push(stateRoot);
    const base = emptyJournal();
    saveJournal(elsJournalPath(stateRoot), {
      ...base,
      workspaces: [{ id: 'w1', name: 'R', rootCwd: '/', purpose: '', host: 'hq-down' },
        { id: 'w2', name: 'Live', rootCwd: '/', purpose: '', host: 'hq-up' }],
      tabs: [{ id: 't1', workspaceId: 'w1', label: 'job', focusPaneId: 'p1' },
        { id: 't2', workspaceId: 'w2', label: 'live', focusPaneId: 'p2' }],
      panes: [{ id: 'p1', tabId: 't1', kind: 'pty', title: 'job', cwd: '/', command: ['true'], state: 'exited', restore: 'cwd', ptyId: 'x', scrollback: '' },
        { id: 'p2', tabId: 't2', kind: 'pty', title: 'live', cwd: '/', command: ['true'], state: 'exited', restore: 'cwd', ptyId: 'y', scrollback: '' }],
    } as unknown as SpaceJournal);
    let clock = T0;
    const probes: number[] = [];
    const liveProbes: number[] = [];
    let finishProbe!: () => void;
    const pending = new Promise<void>((resolve) => { finishProbe = resolve; });
    const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
    store.upsertHost({ name: 'hq-down', elsEndpoint: 'http://127.0.0.1:4101' });
    store.upsertHost({ name: 'hq-up', elsEndpoint: 'http://127.0.0.1:4100' });
    const until = async (ok: () => boolean, ms = 3_000): Promise<void> => {
      const end = Date.now() + ms;
      while (!ok()) { if (Date.now() > end) throw new Error('timed out'); await Bun.sleep(10); }
    };
    const started = await startElsServer({
      stateRoot, stall: false, mailWake: false, shellWorkerSession: false, workerLedger: store,
      now: () => clock, reapIntervalMs: 20,
      workerLedgerProbeHost: async (host) => {
        if (host === 'hq-up') { liveProbes.push(clock); return { offline: false }; }
        probes.push(clock);
        if (clock === T0 + 120_000) { await pending; return { offline: false }; }
        return { offline: true };
      },
    });
    if (!('server' in started)) throw new Error(started.message);
    try {
      await until(() => probes.length === 1 && store.getWorker('worker-p2')?.actualState === 'done');
      // inside the TTL: many reap ticks on the same server, no new probe of the offline host
      clock = T0 + 59_000;
      await until(() => liveProbes.filter((at) => at === T0 + 59_000).length >= 2);
      expect(probes).toEqual([T0]);
      expect(store.getWorker('worker-p1')).toBeUndefined();
      expect(store.getWorker('worker-p2')?.actualState).toBe('done');
      // after the TTL: the next reap tick probes it exactly once more, then holds again
      clock = T0 + 60_000;
      await until(() => probes.length === 2);
      await until(() => liveProbes.filter((at) => at === T0 + 60_000).length >= 2);
      expect(probes).toEqual([T0, T0 + 60_000]);
      // A successful probe completing after shutdown must not register a new row.
      clock = T0 + 120_000;
      await until(() => probes.length === 3);
    } finally {
      await started.close();
      finishProbe();
      await Bun.sleep(0);
      expect(store.getWorker('worker-p1')).toBeUndefined();
      store.close();
    }
  });
});
