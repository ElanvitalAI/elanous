import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentEventEmitter } from '../agent-events/emit.js';
import { MsgStore } from '../msg/msg-store.js';
import { __stopDesktopPaneEventHostForTest, DesktopPaneEventStore, desktopPaneEventEnv, desktopPaneEvents, desktopPaneEventSocketPath, ensureDesktopPaneEventHost } from './pane-events-host.js';

const roots: string[] = [];
afterEach(() => { __stopDesktopPaneEventHostForTest(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('a real eln emitter in a desktop pane reaches the host: last state, children, release', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dpe-'));
  roots.push(root);
  const socketPath = ensureDesktopPaneEventHost(root, 12);
  expect(socketPath).toBe(desktopPaneEventSocketPath(root));
  const env = desktopPaneEventEnv('split-abc', socketPath)!;
  expect(env).toEqual({ ELANOUS_EVENT_SOCKET: socketPath!, ELANOUS_EVENT_PANE: 'split-abc', ELANOUS_EVENT_WS: 'desktop' });
  const emitter = createAgentEventEmitter({ ws: env.ELANOUS_EVENT_WS!, socketPath: env.ELANOUS_EVENT_SOCKET!, pane: env.ELANOUS_EVENT_PANE!, now: () => 5_000 });
  emitter.seatState({ state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', detail: 'Run bun test?' });
  emitter.child.start({ id: 'c1', source: 'subagent', label: 'review the diff' });
  await emitter.flush();
  expect(desktopPaneEvents().get('split-abc')).toEqual({
    event: { state: 'waiting-input', code: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', message: 'Run bun test?', at: 5_000 },
    children: [{ id: 'c1', label: 'review the diff', source: 'subagent', state: 'working' }],
  });
  emitter.child.end('c1', true, 'ok');
  emitter.release();
  await emitter.flush();
  expect(desktopPaneEvents().get('split-abc')).toEqual({ event: null, children: [{ id: 'c1', label: 'review the diff', source: 'subagent', state: 'done' }] });
});

test('frames of other workspaces, without a pane, or out of order are ignored', () => {
  const store = new DesktopPaneEventStore(12);
  const frame = (over: Record<string, unknown>) => ({ op: 'event', v: 1, ws: 'desktop', pane: 'split-1', sid: 's', seq: 1, at: 1, event: { kind: 'state', state: 'working' }, ...over });
  expect(store.apply(frame({ ws: 'OP' }))).toBe(false);
  expect(store.apply(frame({ pane: undefined }))).toBe(false);
  expect(store.apply(frame({ seq: 2 }))).toBe(true);
  expect(store.apply(frame({ seq: 2, event: { kind: 'state', state: 'idle' } }))).toBe(false);
  expect(store.get('split-1').event?.state).toBe('working');
  expect(store.get('split-unknown')).toEqual({ event: null, children: [] });
});

test('a pane keeps only the newest children (policy panes.children_kept)', () => {
  const store = new DesktopPaneEventStore(2);
  for (const [seq, id] of [[1, 'c1'], [2, 'c2'], [3, 'c3']] as const) {
    store.apply({ op: 'event', v: 1, ws: 'desktop', pane: 'split-1', sid: 's', seq, at: 1, event: { kind: 'child', action: 'start', id, source: 'subagent', label: id } });
  }
  expect(store.get('split-1').children.map((c) => c.id)).toEqual(['c2', 'c3']);
});

test('handoff remains available after recreating the pane event store', () => {
  const root = mkdtempSync(join(tmpdir(), 'dpe-handoff-'));
  roots.push(root);
  const path = join(root, 'messages.db');
  const panes = ['split-a', 'split-b'];
  new DesktopPaneEventStore(2, path).receiveHandoff({ from: panes[0], to: panes[1], message: 'Review this.' }, panes);
  const reopened = new DesktopPaneEventStore(2, path);
  expect(reopened.readHandoffs(panes)).toEqual([{ from: 'split-a', to: 'split-b', message: 'Review this.' }]);
  const mail = new MsgStore(path);
  try {
    const messages = mail.list('session:split-b');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ from: 'session:split-a', to: 'session:split-b', body: 'Review this.', kind: 'desktop-pane-handoff' });
    expect(mail.listReceipts({ messageId: messages[0]!.id }).map(receipt => receipt.state)).toEqual(['posted']);
  } finally { mail.close(); }
});

test('a long instance root moves the socket under the temp dir (sun_path limit)', () => {
  const long = `/x/${'d'.repeat(120)}`;
  expect(desktopPaneEventSocketPath(long).startsWith(tmpdir())).toBe(true);
  expect(desktopPaneEventEnv('split-1', null)).toBeNull();
});
