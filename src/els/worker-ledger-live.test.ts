// ELS-WORKER-LEDGER-LIVE — the live els reporter on a real WorkerRegistryStore (literal expectations, no product constants).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { reportWorkerSpawned } from '../nexus/worker-registry/els-report.js';
import { contractStateOfPane, createLiveElsWorkerReporter, livePaneFacts, loadElsWorkerLedgerPolicy } from './worker-ledger-live.js';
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
    policy: { terminalKeepMinutes: 60, terminalKeepMs: 60 * oneMinute, sameStateRewriteMinutes: 5, sameStateRewriteMs: 5 * oneMinute, busyTimeoutMs: 250 },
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
    expect(loadElsWorkerLedgerPolicy()).toEqual({ terminalKeepMinutes: 60, terminalKeepMs: 3_600_000, sameStateRewriteMinutes: 5, sameStateRewriteMs: 300_000, busyTimeoutMs: 250 });
    const dir = mkdtempSync(join(tmpdir(), 'els-ledger-policy-'));
    dirs.push(dir);
    expect(loadElsWorkerLedgerPolicy(join(dir, 'none.yaml')).terminalKeepMs).toBe(3_600_000);
    writeFileSync(join(dir, 'p.yaml'), 'terminal_keep_minutes: 2\nsame_state_rewrite_minutes: -1\n');
    expect(loadElsWorkerLedgerPolicy(join(dir, 'p.yaml'))).toEqual({ terminalKeepMinutes: 2, terminalKeepMs: 120_000, sameStateRewriteMinutes: 5, sameStateRewriteMs: 300_000, busyTimeoutMs: 250 });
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
});
