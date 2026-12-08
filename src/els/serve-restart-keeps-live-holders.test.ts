// SERVE-RESTART-KEEPS-LIVE-HOLDERS (12-08 13:31 KST · mshq): a rail els-refresh restarted the els server; its boot
// blocked the event loop longer than the holder connect deadline, so the handshake timer of every adopted holder fired
// before the poll phase read the pongs. 12 seat panes (OP · UX · TC · MK · HAND-02/04/05/06 …) were recorded «holder
// connection lost (no exit report)» at 13:31:45.265–.283 while their holders and eln sessions kept running — and an
// exited row is never adopted again, so every later restart kept them dead.
// Scenes: ① a connect callback that arrives after a stalled boot still gets the full pong window (core of the fault)
//         ② the next start adopts a «connection lost» row whose holder still answers (recovery)
//         edges: a lost row with no holder stays exited · a row that exited with a real report is never re-asked ·
//                a real holder (startHolder) behind a lost row comes back live end to end.

import { afterEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from './core.js';
import { connectHolderElsPty, holderHandshakePolicyPath, loadHolderHandshakePolicy, reattachHolder, startHolder, type HolderMeta } from './holder.js';
import { emptyJournal, type SpaceJournal } from './space.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  const pending = [...cleanups];
  cleanups.length = 0;
  for (const cleanup of pending.reverse()) await cleanup();
});

class FakeSocket extends EventEmitter {
  destroyed = false;
  sent: string[] = [];
  write(line: string) { this.sent.push(JSON.parse(line).op); return true; }
  destroy() { this.destroyed = true; this.emit('close'); return this; }
  receive(message: object) { this.emit('data', Buffer.from(`${JSON.stringify(message)}\n`)); }
}
const meta: HolderMeta = { paneId: 'pane', ptyId: 'generation', pid: 42, cwd: '/', command: ['fake'], title: 'fake', socketPath: '/fake', startedAt: 0, cols: 80, rows: 24 };
const macrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test('① a connect callback that arrives after a stalled boot still gets the full pong window', async () => {
  const socket = new FakeSocket();
  const realNow = Date.now;
  let exits = 0;
  try {
    const pty = connectHolderElsPty('/fake', 'pane', meta, () => undefined, (() => socket as unknown as Socket) as never);
    pty.onExit(() => { exits++; });
    // The serve boot blocks its loop for 12 s after the reattach call (12 s — past the 5 s connect window).
    const stalledAt = realNow() + 12_000;
    Date.now = () => stalledAt;
    socket.emit('connect');
    // The loop turns once before the holder's pong is read (the timers phase runs before the poll phase).
    await macrotask();
    expect(exits).toBe(0);
    socket.receive({ type: 'pong', paneId: 'pane', ptyId: 'generation', pid: 42 });
    expect(exits).toBe(0);
    expect(pty.isAlive()).toBe(true);
    expect(socket.destroyed).toBe(false);
    pty.detach?.();
  } finally {
    Date.now = realNow;
  }
});

function lostRowFixture(exitReason: string): SpaceJournal {
  const stub = (): ElsPty => ({ id: 'seed', isAlive: () => true, write: () => {}, writeAll: async () => {},
    bracketedPasteEnabled: () => true, renderScreen: async () => '', onExit: () => {}, kill: () => {} });
  let stored: SpaceJournal = emptyJournal();
  expect(createElsCore({ load: () => stored, save: (next) => { stored = next; }, spawn: () => stub() })
    .newPane({ ws: 'ws-seat', cwd: '/', command: ['eln', '--name', 'mk'] }).exitCode).toBe(0);
  return { ...stored, panes: stored.panes.map((pane) => ({ ...pane, state: 'exited' as const, ptyId: '',
    exitedAt: 1_796_704_305_283, exitCode: null, exitReason, scrollback: 'LAST_SCREEN_7M' })) };
}
const liveStub = (id: string): ElsPty => ({ id, isAlive: () => true, write: () => {}, writeAll: async () => {},
  bracketedPasteEnabled: () => true, renderScreen: async () => 'LIVE', onExit: () => {}, kill: () => {} });

test('② the next start adopts a «connection lost» row whose holder still answers', () => {
  let journal = lostRowFixture('holder connection lost (no exit report)');
  const paneId = journal.panes[0]!.id;
  const asked: string[] = [];
  const core = createElsCore({ load: () => journal, save: (next) => { journal = next; },
    spawn: () => { throw new Error('spawn must not be called'); },
    reattach: (pane) => { asked.push(pane.id); return liveStub(`h:${pane.id}`); } });
  expect(core.start()).toBeUndefined();
  expect(asked).toEqual([paneId]);
  const row = journal.panes[0]!;
  expect(row.state).toBe('idle');
  expect(row.ptyId).toBe(`h:${paneId}`);
  expect(row.exitReason).toBeUndefined();
  expect(row.exitedAt).toBeUndefined();
  expect(row.exitCode).toBeUndefined();
  expect(core.exitedPanes()).toEqual([]);
});

test('edge: a «connection lost» row whose holder is really gone stays exited as recorded', () => {
  let journal = lostRowFixture('holder connection lost (no exit report)');
  const core = createElsCore({ load: () => journal, save: (next) => { journal = next; },
    spawn: () => { throw new Error('spawn must not be called'); },
    reattach: () => undefined });
  expect(core.start()).toBeUndefined();
  const row = journal.panes[0]!;
  expect(row.state).toBe('exited');
  expect(row.ptyId).toBe('');
  expect(row.exitReason).toBe('holder connection lost (no exit report)');
  expect(row.scrollback).toBe('LAST_SCREEN_7M');
});

test('edge: a row that exited with a real exit report is never re-asked', () => {
  let journal = lostRowFixture('exit 0');
  let asked = 0;
  const core = createElsCore({ load: () => journal, save: (next) => { journal = next; },
    spawn: () => { throw new Error('spawn must not be called'); },
    reattach: () => { asked++; return liveStub('h:never'); } });
  expect(core.start()).toBeUndefined();
  expect(asked).toBe(0);
  expect(journal.panes[0]!.state).toBe('exited');
});

test('edge (real holder): a live holder behind a «connection lost» row comes back live and readable', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-keep-live-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  let journal = lostRowFixture('holder connection lost (no exit report)');
  const paneId = journal.panes[0]!.id;
  const holder = await startHolder({ stateRoot: root, paneId, cwd: root, command: ['/bin/sh', '-c', 'exec cat'], title: 'mk' });
  cleanups.push(() => holder.close());
  const adopted: (ElsPty | undefined)[] = [];
  const core = createElsCore({ load: () => journal, save: (next) => { journal = next; },
    spawn: () => { throw new Error('spawn must not be called'); },
    reattach: (pane) => { const pty = reattachHolder(root, pane.id); adopted.push(pty); return pty; } });
  cleanups.push(() => { adopted[0]?.detach?.(); });
  expect(core.start()).toBeUndefined();
  expect(adopted[0]?.id).toBe(`h:${paneId}`);
  expect(journal.panes[0]!.state).toBe('idle');
  expect(typeof (await adopted[0]!.renderScreen())).toBe('string');
  expect(adopted[0]!.isAlive()).toBe(true);
}, 15_000);

test('edge (reaper): a «connection lost» row is kept past retention while its holder still runs · reaped once it is gone', () => {
  let journal = lostRowFixture('holder connection lost (no exit report)');
  const paneId = journal.panes[0]!.id;
  let holderLive = true;
  const archived: string[] = [];
  const core = createElsCore({ load: () => journal, save: (next) => { journal = next; },
    spawn: () => { throw new Error('spawn must not be called'); },
    archiveExited: (pane) => { archived.push(pane.id); return undefined; },
    holderStillLive: () => holderLive,
    exitedRetentionMs: 0 });
  expect(core.start()).toBeUndefined();
  expect(core.reapExited()).toBe(0);
  expect(core.reapPane(paneId).refused).toBe('live');
  expect(journal.panes.map((pane) => pane.id)).toEqual([paneId]);
  holderLive = false;
  expect(core.reapExited()).toBe(1);
  expect(archived).toEqual([paneId]);
  expect(journal.panes).toEqual([]);
});

test('policy: the handshake window and stall grace come from graphs/policies/els-holder-handshake.yaml', () => {
  expect(loadHolderHandshakePolicy(holderHandshakePolicyPath())).toEqual({ timeoutMs: 5000, lateSlackMs: 1000, lateGraceMs: 2000 });
  const dir = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-hs-policy-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'p.yaml');
  writeFileSync(path, 'timeout_ms: 9000\nlate_slack_ms: -1\nlate_grace_ms: oops\n');
  expect(loadHolderHandshakePolicy(path)).toEqual({ timeoutMs: 9000, lateSlackMs: 1000, lateGraceMs: 2000 });
  expect(loadHolderHandshakePolicy(join(dir, 'missing.yaml'))).toEqual({ timeoutMs: 5000, lateSlackMs: 1000, lateGraceMs: 2000 });
});
