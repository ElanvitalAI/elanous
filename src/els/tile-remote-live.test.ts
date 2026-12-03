// ELS-TILE-REMOTE-LIVE (0.4.8 P2 · FU of ELS-TILE-MODE #40212):
// Synthetic-universe verification:
//   1. Two remote panes (1 live, 1 disconnected/failed) + 1 local pane in `els` tile mode:
//      - 2 tiles show `🌐`
//      - 1 live remote tile updates its screen with fresh bytes within the 10s SLO
//      - 1 disconnected remote tile shows `offline`
//   2. Failure path (mandatory): remote read timeout injected -> 0 local tile stalls; hung remote tile transitions to `offline`.
//   3. Recovery: previously offline remote tile resumes live bytes when host answers again.
import { describe, expect, test } from 'bun:test';
import { createAttachApp } from './attach-app.js';
import type { AttachHandlers, Attached } from './attach-client.js';
import type { ElsResult } from './core.js';
import type { ElsRequest } from './server.js';
import { createRemoteTilePoller } from './tile-remote-live.js';
import { tileFrameRows } from './tile-view.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;:?]*[A-Za-z]/g, '');
const cells = (text: string): number => Bun.stringWidth(plain(text));
const flushMicrotasks = async (rounds = 8): Promise<void> => {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
};

const LOCAL_LIST = JSON.stringify({
  workspaces: [{ id: 'w-hq', name: 'HQ' }],
  tabs: [{ id: 't-local', workspaceId: 'w-hq', label: 'local-1' }],
  panes: [{ pane: 'p-local', tab: 't-local', address: 'w-hq/t-local/p-local', workspace: 'HQ', title: 'local-1', state: 'working', seat: 'LOCAL-1' }],
});

const REMOTE_LIST = JSON.stringify({
  hosts: [
    { name: 'worker-a', reach: 'up' },
    { name: 'worker-b', reach: 'up' },
  ],
  panes: [
    { reach: 'up', host: 'worker-a', ws: 'w1', workspace: 'HND', address: 'worker-a:w1/t1/p-live', pane: 'p-live', title: 'remote-live', state: 'working', seat: 'HAND-R1' },
    { reach: 'up', host: 'worker-b', ws: 'w2', workspace: 'HND', address: 'worker-b:w2/t2/p-down', pane: 'p-down', title: 'remote-down', state: 'working', seat: 'HAND-R2' },
  ],
});

function makeAppHarness(opts: {
  readonly readRemote: (address: string) => Promise<ElsResult>;
  readonly readLocal: () => string;
  readonly remotePollIntervalMs?: number;
  readonly remoteReadTimeoutMs?: number;
}) {
  let clockMs = 1_800_000_000_000;
  const frames: string[] = [];
  const intervals = new Map<number, () => void>();
  let nextInterval = 1;
  let localFrameReads = 0;

  const app = createAttachApp({
    request: async (req: ElsRequest): Promise<ElsResult> => {
      if (req.op === 'ls') return { exitCode: 0, message: LOCAL_LIST };
      if (req.op === 'tile-frame') {
        localFrameReads += 1;
        return { exitCode: 0, message: opts.readLocal() };
      }
      return { exitCode: 0, message: 'ok' };
    },
    attach: (_pane: string, _size: { cols: number; rows: number }, _handlers: AttachHandlers): Attached => ({
      input: () => {},
      resize: () => {},
      scroll: () => {},
      detach: () => {},
    }),
    remote: {
      list: async () => ({ exitCode: 0, message: REMOTE_LIST }),
      read: opts.readRemote,
    },
    tile: {
      all: true,
      remote: true,
      remotePollIntervalMs: opts.remotePollIntervalMs ?? 500, // Source: 내부 문서 `CONDUCTOR` synthetic remote poll cadence
      remoteReadTimeoutMs: opts.remoteReadTimeoutMs ?? 80, // Source: 내부 문서 `CONDUCTOR` synthetic remote read timeout
    },
    now: () => clockMs,
    size: () => ({ cols: 160, rows: 40 }),
    write: (chunk: string) => { frames.push(chunk); },
    memory: { load: () => ({}), save: () => {} },
    cwd: '/tmp/els-remote-tile-test',
    env: {},
    pollMs: 2500, // Source: 내부 문서 `CONDUCTOR` synthetic list poll cadence
    chatCommand: ['elanous'],
    setInterval: (fn: () => void, _ms: number) => {
      const id = nextInterval++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval: (id: unknown) => { intervals.delete(Number(id)); },
  });

  const tick = async (advanceMs: number) => {
    clockMs += advanceMs;
    for (const fn of [...intervals.values()]) fn();
    await flushMicrotasks();
  };

  return {
    app,
    tick,
    frames,
    latestFrame: () => plain(frames.at(-1) ?? ''),
    get localFrameReads() { return localFrameReads; },
    stop: () => { app.key('\x02'); app.key('q'); },
  };
}

describe('ELS-TILE-REMOTE-LIVE: live 🌐 remote tiles, offline badge, and non-blocking timeout isolation', () => {
  test('pure renderer draws 🌐 + live bytes for live remote tile and 🌐 + offline for offline remote tile with exact cell widths', () => {
    const out = tileFrameRows({
      cols: 120,
      rows: 20,
      focus: 0,
      tiles: [
        { pane: 'worker-a:w1/t1/p-live', title: 'remote-live', state: 'working', remote: true, screen: '[screen 80x24]\nremote live byte stream #42' },
        { pane: 'worker-b:w2/t2/p-down', title: 'remote-down', state: 'working', remote: true, offline: true },
      ],
    });
    expect(out).toHaveLength(20);
    for (const line of out) expect(cells(line)).toBe(120);
    const rendered = out.map(plain).join('\n');
    expect((rendered.match(/🌐/g) ?? []).length).toBe(2);
    expect(rendered).toContain('remote live byte stream #42');
    expect(rendered).toContain('offline');
  });

  test('2 remote panes (1 alive, 1 disconnected) in tile mode: 2 🌐 tiles, live remote bytes refresh < 10s, disconnected shows offline, and recovery restores live screen', async () => {
    let remoteLiveSeq = 1;
    let remoteDownOnline = false;
    let localSeq = 1;

    const h = makeAppHarness({
      readLocal: () => `[screen 80x24]\nlocal-tick-${localSeq}`,
      readRemote: async (address) => {
        if (address === 'worker-a:w1/t1/p-live') {
          return { exitCode: 0, message: `[screen 80x24]\nremote-live-bytes-${remoteLiveSeq}` };
        }
        if (address === 'worker-b:w2/t2/p-down') {
          if (!remoteDownOnline) return { exitCode: 1, message: 'ssh: host unreachable' };
          return { exitCode: 0, message: '[screen 80x24]\nremote-b-recovered' };
        }
        return { exitCode: 1, message: 'unknown pane' };
      },
    });

    await h.app.start();
    await flushMicrotasks();

    // First snapshot: both remote tiles show 🌐; live remote shows seq 1; disconnected remote shows offline.
    const snap1 = h.latestFrame();
    expect((snap1.match(/🌐/g) ?? []).length).toBe(2);
    expect(snap1).toContain('remote-live-bytes-1');
    expect((snap1.match(/\boffline\b/g) ?? []).length).toBe(1);
    expect(snap1).toContain('local-tick-1');

    // Advance 1s (< 10s SLO) with new live bytes on worker-a -> fresh bytes appear in snapshot!
    remoteLiveSeq = 2;
    localSeq = 2;
    await h.tick(1000);
    const snap2 = h.latestFrame();
    expect((snap2.match(/🌐/g) ?? []).length).toBe(2);
    expect(snap2).toContain('remote-live-bytes-2');
    expect((snap2.match(/\boffline\b/g) ?? []).length).toBe(1);
    expect(snap2).toContain('local-tick-2');

    // Recovery: worker-b comes back online -> offline clears and live bytes render.
    remoteDownOnline = true;
    await h.tick(1000);
    const snap3 = h.latestFrame();
    expect(snap3).toContain('remote-b-recovered');
    expect(snap3).not.toContain('offline');

    h.stop();
    await h.app.done;
  });

  test('failure path: remote read timeout injected -> 0 local tile stalls and timed-out remote tile flips to offline', async () => {
    let localSeq = 1;
    let remoteLiveSeq = 1;
    let hungCalls = 0;

    const h = makeAppHarness({
      remotePollIntervalMs: 500,
      remoteReadTimeoutMs: 60, // Source: 내부 문서 `CONDUCTOR` fast synthetic timeout bound
      readLocal: () => `[screen 80x24]\nlocal-smooth-${localSeq}`,
      readRemote: async (address) => {
        if (address === 'worker-a:w1/t1/p-live') {
          return { exitCode: 0, message: `[screen 80x24]\nworker-a-live-${remoteLiveSeq}` };
        }
        if (address === 'worker-b:w2/t2/p-down') {
          hungCalls += 1;
          // Never resolves -> forces the per-pane read timeout path!
          return await new Promise<ElsResult>(() => {});
        }
        return { exitCode: 1, message: 'unknown' };
      },
    });

    await h.app.start();
    await flushMicrotasks();

    // Immediately while worker-b is hanging, local tiles MUST keep polling and repainting with 0 stalls!
    expect(hungCalls).toBe(1);
    const readsBefore = h.localFrameReads;
    for (let step = 2; step <= 4; step++) {
      localSeq = step;
      await h.tick(500);
      expect(h.latestFrame()).toContain(`local-smooth-${step}`);
    }
    expect(h.localFrameReads).toBeGreaterThanOrEqual(readsBefore + 3);

    // Wait past the 60ms remote read timeout -> hung remote tile transitions to `offline`,
    // while live remote tile worker-a and local tile continue updating cleanly.
    await new Promise((resolve) => setTimeout(resolve, 110)); // Source: 내부 문서 `CONDUCTOR` > 60ms synthetic timeout
    await flushMicrotasks();
    remoteLiveSeq = 2;
    localSeq = 5;
    await h.tick(600);

    const afterTimeout = h.latestFrame();
    expect((afterTimeout.match(/🌐/g) ?? []).length).toBe(2);
    expect(afterTimeout).toContain('local-smooth-5');
    expect(afterTimeout).toContain('worker-a-live-2');
    expect((afterTimeout.match(/\boffline\b/g) ?? []).length).toBe(1);

    h.stop();
    await h.app.done;
  });

  test('poller marks stale remote rows offline immediately without issuing SSH reads and prunes unseen panes', () => {
    let readCalls = 0;
    let updates = 0;
    const poller = createRemoteTilePoller({
      read: async () => { readCalls += 1; return { exitCode: 0, message: 'ok' }; },
      maxScreenBytes: 32768, // Source: 내부 문서 `CONDUCTOR` els-tile-fps.yaml cap
      maxScreenLines: 120, // Source: 내부 문서 `CONDUCTOR` els-tile-fps.yaml cap
      onUpdate: () => { updates += 1; },
    });
    try {
      poller.sync([{ pane: 'worker-z:w1/t1/p1', state: 'working', stale: true }]);
      expect(readCalls).toBe(0);
      expect(poller.isOffline('worker-z:w1/t1/p1')).toBe(true);
      expect(updates).toBe(1);

      poller.sync([]);
      expect(poller.isOffline('worker-z:w1/t1/p1')).toBe(false);
    } finally {
      poller.dispose();
    }
  });
});
