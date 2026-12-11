import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopPaneWorldActor } from './pane-world-actor.js';
import { DesktopPaneEventStore } from './pane-events-host.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { MsgStore } from '../msg/msg-store.js';
import type { WorkerWatchEvent } from '../nexus/worker-registry/types.js';

test('detached tile keeps worker running and replays missed events from its cursor', () => {
  const store = new WorkerRegistryStore(':memory:');
  try {
    store.registerWorker({ id: 'tile-worker', kind: 'pane-agent' });
    store.setActualState('tile-worker', 'working');
    const cursor = store.currentRevision();
    const initial: WorkerWatchEvent[] = [];
    const detach = store.subscribe(event => initial.push(event));
    detach();
    store.setActualState('tile-worker', 'stalled');
    store.setActualState('tile-worker', 'working');
    expect(store.getWorker('tile-worker')?.actualState).toBe('working');
    expect(initial).toEqual([]);
    const replay: WorkerWatchEvent[] = [];
    const detachAgain = store.subscribeSince(cursor, event => replay.push(event));
    expect(replay.map(event => event.toState)).toEqual(['stalled', 'working']);
    detachAgain();
  } finally { store.close(); }
});

test('replay remains ordered when a listener writes and switches to live delivery', () => {
  const store = new WorkerRegistryStore(':memory:');
  try {
    store.registerWorker({ id: 'tile-worker', kind: 'pane-agent' });
    const cursor = store.currentRevision();
    store.setActualState('tile-worker', 'working');
    store.setActualState('tile-worker', 'stalled');
    const states: Array<string | null> = [];
    const detach = store.subscribeSince(cursor, event => {
      states.push(event.toState);
      if (event.toState === 'working' && states.length === 1) store.setActualState('tile-worker', 'done');
    });
    store.setActualState('tile-worker', 'working');
    detach();
    store.setActualState('tile-worker', 'stalled');
    expect(states).toEqual(['working', 'stalled', 'done', 'working']);
    expect(() => store.subscribeSince(-1, () => {})).toThrow('invalid watch cursor');
    expect(() => store.subscribeSince(store.currentRevision() + 1, () => {})).toThrow('watch cursor expired');
  } finally { store.close(); }
});

test('failed replay unsubscribes and expired cursors fail closed', () => {
  const store = new WorkerRegistryStore(':memory:');
  try {
    store.registerWorker({ id: 'tile-worker', kind: 'pane-agent' });
    const cursor = store.currentRevision();
    store.setActualState('tile-worker', 'working');
    let calls = 0;
    expect(() => store.subscribeSince(cursor, () => { calls++; throw new Error('consumer failed'); })).toThrow('consumer failed');
    store.setActualState('tile-worker', 'stalled');
    expect(calls).toBe(1);
    store.db.query('DELETE FROM worker_watch WHERE seq = ?').run(cursor);
    expect(() => store.subscribeSince(cursor, () => {})).toThrow('watch cursor expired; resnapshot');
  } finally { store.close(); }
});

test('replay resumes from the persisted cursor after reopening the registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'pane-watch-'));
  const path = join(root, 'registry.sqlite');
  try {
    const first = new WorkerRegistryStore(path);
    first.registerWorker({ id: 'tile-worker', kind: 'pane-agent' });
    const cursor = first.currentRevision();
    first.setActualState('tile-worker', 'working');
    first.close();
    const reopened = new WorkerRegistryStore(path);
    try {
      const states: Array<string | null> = [];
      const detach = reopened.subscribeSince(cursor, event => states.push(event.toState));
      expect(states).toEqual(['working']);
      expect(reopened.getWorker('tile-worker')?.actualState).toBe('working');
      detach();
    } finally { reopened.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('subscription catches up committed events written by another registry connection', () => {
  const root = mkdtempSync(join(tmpdir(), 'pane-watch-peer-'));
  try {
    const path = join(root, 'registry.sqlite');
    const first = new WorkerRegistryStore(path);
    const second = new WorkerRegistryStore(path);
    try {
      first.registerWorker({ id: 'tile-worker', kind: 'pane-agent' });
      const states: Array<string | null> = [];
      const detach = first.subscribeSince(first.currentRevision(), event => states.push(event.toState));
      second.setActualState('tile-worker', 'stalled');
      first.setActualState('tile-worker', 'working');
      expect(states).toEqual(['stalled', 'working']);
      detach();
    } finally { second.close(); first.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('pane handoff survives event store recreation without changing the overview projection', () => {
  const root = mkdtempSync(join(tmpdir(), 'pane-handoff-'));
  try {
    const path = join(root, 'messages.db');
    const panes = ['split-sender', 'split-receiver'];
    const first = new DesktopPaneEventStore(1, path);
    first.receiveHandoff({ from: panes[0], to: panes[1], message: 'Review this.' }, panes);
    const reopened = new DesktopPaneEventStore(1, path);
    expect(reopened.readHandoffs([])).toEqual([]);
    expect(reopened.readHandoffs(panes)).toEqual([{ from: 'split-sender', to: 'split-receiver', message: 'Review this.' }]);
    expect(() => reopened.receiveHandoff({ from: panes[0], to: panes[1], message: ' ' }, panes)).toThrow('Handoff message is empty.');
    const mail = new MsgStore(path);
    try {
      const messages = mail.list('session:split-receiver');
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ from: 'session:split-sender', to: 'session:split-receiver', body: 'Review this.', kind: 'desktop-pane-handoff' });
      expect(mail.listReceipts({ messageId: messages[0]!.id }).map(receipt => receipt.state)).toEqual(['posted']);
    } finally { mail.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('pane adapter declares identity, local placement and launcher capability', () => {
  const input = { terminalId: 'split-example', host: 'test-host', cwd: '/projects/sample/', owner: 'test-owner' };
  expect(desktopPaneWorldActor({ ...input, launcher: 'claude' })).toEqual({
    id: 'pane:desktop/split-example@test-host', kind: 'pane', host: 'test-host', owner: 'test-owner',
    purpose: 'claude · sample', placement: 'local', capabilities: { shell: 'claude' },
  });
  expect(desktopPaneWorldActor({ ...input, launcher: 'unknown' })).toMatchObject({
    purpose: 'unknown · sample', capabilities: { shell: 'unknown' },
  });
  expect(desktopPaneWorldActor(input)).toMatchObject({
    purpose: 'unknown · sample', capabilities: { shell: 'unknown' },
  });
});
