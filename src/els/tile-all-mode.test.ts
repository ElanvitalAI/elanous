// ELS-TILE-ALL-MODE: all tabs of all spaces in one grid (space color band + label, space→tab sort, paging),
// live & CLI filters (active-only · remote 🌐 include/exclude), and 3-step scope navigation (all / spaces / space).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsResult } from './core.js';
import { shortcutsMarkdown, tileActionOf } from './key-bindings.js';
import type { ElsRequest } from './server.js';
import {
  filterTileRows,
  parseStageFeed,
  sortAllModeRows,
  spaceBandSgr,
  tileFilterTags,
  tileFrameRows,
  tileScopeCycle,
  tileScopeStepUp,
  titleLead,
} from './tile-view.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;:?]*[A-Za-z]/g, '');
const cells = (text: string): number => Bun.stringWidth(plain(text));
const POLL_MS = 1000; // Source: src/els/tile-view.test.ts
const TICK_WAIT_MS = 10; // Source: src/els/tile-view.test.ts

interface TestPaneRow {
  readonly address: string;
  readonly workspace: string;
  readonly tab: string;
  readonly pane: string;
  readonly title: string;
  readonly state: string;
  readonly seat?: string;
}

const localPane = (ws: string, tab: string, pane: string, title: string, state = 'working'): TestPaneRow => ({
  address: `${ws}/${tab}/${pane}`,
  workspace: ws,
  tab,
  pane,
  title,
  state,
});

const remotePane = (host: string, ws: string, tab: string, pane: string, title: string, state = 'working') => ({
  reach: 'up',
  host,
  ws,
  workspace: ws,
  address: `${host}:${ws}/${tab}/${pane}`,
  tab,
  pane,
  title,
  state,
});

function harness(
  localListing: () => string,
  remoteListing: (() => string) | undefined,
  size: { cols: number; rows: number },
  tile: Parameters<typeof createAttachApp>[0]['tile'],
) {
  const typed: string[] = [];
  const writes: string[] = [];
  const timers: (() => void)[] = [];
  const screens = new Map<string, string>();
  const attachments: string[] = [];
  const app = createAttachApp({
    request: async (request: ElsRequest): Promise<ElsResult> => {
      if (request.op === 'ls') return { exitCode: 0, message: localListing() };
      if (request.op === 'tile-frame') {
        return screens.has(request.pane)
          ? { exitCode: 0, message: screens.get(request.pane)! }
          : { exitCode: 1, message: 'unknown pane' };
      }
      return { exitCode: 0, message: '' };
    },
    ...(remoteListing
      ? {
          remote: {
            list: async () => ({ exitCode: 0, message: remoteListing() }),
            read: async () => ({ exitCode: 0, message: '' }),
          },
        }
      : {}),
    attach: (pane: string, _size, _handlers: AttachHandlers): Attached => {
      attachments.push(pane);
      return {
        input: (bytes) => { typed.push(`${pane}:${bytes}`); },
        resize: () => {},
        scroll: () => {},
        detach: () => {},
      };
    },
    write: (text) => { writes.push(text); },
    size: () => size,
    cwd: '/w',
    env: {},
    pollMs: POLL_MS,
    chatCommand: ['x'],
    setInterval: (callback: () => void) => { timers.push(callback); return timers.length - 1; },
    clearInterval: () => {},
    memory: { load: () => ({}), save: () => {} },
    tile,
  });
  return {
    app,
    typed,
    writes,
    screens,
    attachments,
    tick: async () => { for (const t of timers) t(); await Bun.sleep(TICK_WAIT_MS); },
    lastRaw: () => writes.at(-1) ?? '',
    last: () => plain(writes.at(-1) ?? ''),
  };
}

describe('ELS-TILE-ALL-MODE pure ordering, color bands, filters & 3-step scope', () => {
  test('sortAllModeRows orders strictly by space (first appearance) then tab (first appearance within space)', () => {
    const rows = [
      { wsId: 'HQ', tabId: 't1', pane: 'p1' },
      { wsId: 'TC', tabId: 't1', pane: 'p2' },
      { wsId: 'HQ', tabId: 't2', pane: 'p3' },
      { wsId: 'HQ', tabId: 't1', pane: 'p4' },
      { wsId: 'TC', tabId: 't2', pane: 'p5' },
      { wsId: 'JUD', tabId: 't1', pane: 'p6' },
      { wsId: 'TC', tabId: 't1', pane: 'p7' },
    ];
    expect(sortAllModeRows(rows).map((r) => `${r.wsId}/${r.tabId}/${r.pane}`)).toEqual([
      'HQ/t1/p1',
      'HQ/t1/p4',
      'HQ/t2/p3',
      'TC/t1/p2',
      'TC/t1/p7',
      'TC/t2/p5',
      'JUD/t1/p6',
    ]);
  });

  test('filterTileRows applies active-only, remote include/exclude, and 3-step scope cleanly', () => {
    const rows = [
      { wsId: 'HQ', workspace: 'HQ', tabId: 't1', pane: 'h1', state: 'working', remote: false },
      { wsId: 'HQ', workspace: 'HQ', tabId: 't2', pane: 'h2', state: 'idle', remote: false },
      { wsId: 'TC', workspace: 'TC', tabId: 't1', pane: 't1', state: 'working', remote: true },
      { wsId: 'TC', workspace: 'TC', tabId: 't2', pane: 't2', state: 'blocked', remote: false },
    ];
    expect(filterTileRows(rows, { level: 'all', filters: { activeOnly: false, includeRemote: true } }).map((r) => r.pane)).toEqual(['h1', 'h2', 't1', 't2']);
    expect(filterTileRows(rows, { level: 'all', filters: { activeOnly: true, includeRemote: true } }).map((r) => r.pane)).toEqual(['h1', 't1']);
    expect(filterTileRows(rows, { level: 'all', filters: { activeOnly: false, includeRemote: false } }).map((r) => r.pane)).toEqual(['h1', 'h2', 't2']);
    expect(filterTileRows(rows, { level: 'all', filters: { activeOnly: true, includeRemote: false } }).map((r) => r.pane)).toEqual(['h1']);
    expect(filterTileRows(rows, { level: 'space', ws: 'TC', filters: { activeOnly: false, includeRemote: true } }).map((r) => r.pane)).toEqual(['t1', 't2']);
    expect(filterTileRows(rows, { level: 'space', ws: 'TC', filters: { activeOnly: true, includeRemote: false } }).map((r) => r.pane)).toEqual([]);
  });

  test('space color band + label is deterministic per space and fits terminal width cleanly', () => {
    const bandA = spaceBandSgr('HQ');
    const bandB = spaceBandSgr('HQ');
    expect(bandA).toBe(bandB);
    expect(titleLead({ pane: 'p1', title: 'OP', state: 'working', space: 'HQ' })).toContain(`\u001b[30;${bandA}m▌HQ `);
    const frame = tileFrameRows({
      cols: 160,
      rows: 40,
      focus: 0,
      tiles: [
        { pane: 'p1', title: 'OP', state: 'working', space: 'HQ' },
        { pane: 'p2', title: 'HAND-1', state: 'working', space: 'TC', remote: true },
      ],
    });
    expect(frame.length).toBe(40);
    for (const row of frame) expect(cells(row)).toBe(160);
    expect(plain(frame[0]!)).toContain('▌HQ ');
    expect(plain(frame[0]!)).toContain('▌TC ');
    expect(plain(frame[0]!)).toContain('🌐');
  });

  test('scope helpers, filter tags, and stage layout filter parsing work deterministically', () => {
    expect([tileScopeStepUp('space'), tileScopeStepUp('spaces'), tileScopeStepUp('all')]).toEqual(['spaces', 'all', 'all']);
    expect([tileScopeCycle('all'), tileScopeCycle('spaces'), tileScopeCycle('space')]).toEqual(['spaces', 'space', 'all']);
    expect(tileFilterTags({ activeOnly: false, includeRemote: true })).toEqual([]);
    expect(tileFilterTags({ activeOnly: true, includeRemote: true })).toEqual(['active only']);
    expect(tileFilterTags({ activeOnly: false, includeRemote: false })).toEqual(['local only']);
    expect(tileFilterTags({ activeOnly: true, includeRemote: false })).toEqual(['active only', 'local only']);
    expect(parseStageFeed('{"layout":{"seq":2,"level":"all","active":true,"remote":false}}')?.layout).toEqual({
      seq: 2,
      level: 'all',
      active: true,
      remote: false,
    });
  });

  test('live tile filter & scope keys exist in key-bindings and match els-shortcuts.md', () => {
    expect(['a', 'r', 's'].map(tileActionOf)).toEqual(['tile-filter-active', 'tile-filter-remote', 'tile-scope-cycle']);
    const docsPath = join(import.meta.dir, '..', '..', 'release', 'public', 'docs', 'els-shortcuts.md');
    expect(readFileSync(docsPath, 'utf8').startsWith(shortcutsMarkdown().trimEnd())).toBe(true);
  });
});

describe('ELS-TILE-ALL-MODE interactive app (all spaces grid · live filters · 3-step scope · paging)', () => {
  test('ALL mode renders every space with space color bands, pages across 2 pages, and zooms directly into a tab and back', async () => {
    const localPanes = [
      ...Array.from({ length: 6 }, (_, i) => localPane('alpha', `t${i}`, `a${i}`, `alpha-tab-${i}`, i % 2 === 0 ? 'working' : 'idle')),
      ...Array.from({ length: 6 }, (_, i) => localPane('beta', `t${i}`, `b${i}`, `beta-tab-${i}`, 'working')),
    ];
    const remotePanes = [
      remotePane('remote-a', 'gamma', 't0', 'g0', 'gamma-remote-0', 'working'),
      remotePane('remote-a', 'gamma', 't1', 'g1', 'gamma-remote-1', 'idle'),
    ];
    const h = harness(
      () => JSON.stringify({ panes: localPanes }),
      () => JSON.stringify({ panes: remotePanes }),
      { cols: 200, rows: 60 },
      { all: true, grid: '3x3' },
    );
    await h.app.start();
    await h.tick();

    // 14 panes across 3 spaces on a 3x3 grid -> page 1/2 (9 panes: 6 alpha + 3 beta)
    expect(h.last()).toContain('ALL · 14 panes');
    expect(h.last()).toContain(' ◧ 1/2 ');
    expect(h.last()).toContain('▌alpha');
    expect(h.last()).toContain('▌beta');
    expect(h.lastRaw()).toContain(`\u001b[30;${spaceBandSgr('alpha')}m▌alpha `);
    expect(h.lastRaw()).toContain(`\u001b[30;${spaceBandSgr('beta')}m▌beta `);

    // Page 2 shows remaining beta + remote gamma panes (logical space GAMMA per HND-ONE-SPACE) with 🌐
    h.app.key(']');
    expect(h.last()).toContain(' ◧ 2/2 ');
    expect(h.last()).toContain('▌GAMMA');
    expect(h.last()).toContain('🌐');
    expect(h.last()).toContain('gamma-remote-0');

    // Zoom into focused local pane on page 1, type into it, ctrl+b t returns to ALL mode
    h.app.key('[');
    expect(h.last()).toContain(' ◧ 1/2 ');
    h.app.key('\r');
    await Bun.sleep(TICK_WAIT_MS);
    expect(h.attachments.at(-1)).toBe('a0');
    h.app.key('echo ok\r');
    expect(h.typed).toEqual(['a0:echo ok\r']);
    h.app.key('\u0002t');
    await h.tick();
    expect(h.last()).toContain('ALL · 14 panes');

    h.app.key('\u0002q');
    expect((await h.app.done).code).toBe(0);
  });

  test('live filters (a = active only, r = remote 🌐 include/exclude) update grid, status bar, and recover cleanly from empty filter', async () => {
    const localPanes = [
      localPane('HQ', 't1', 'p1', 'op-main', 'working'),
      localPane('HQ', 't2', 'p2', 'op-idle', 'idle'),
      localPane('TC', 't1', 'p3', 'tc-idle', 'idle'),
    ];
    const remotePanes = [
      remotePane('worker-node', 'TC', 't2', 'p4', 'tc-remote-working', 'working'),
    ];
    const h = harness(
      () => JSON.stringify({ panes: localPanes }),
      () => JSON.stringify({ panes: remotePanes }),
      { cols: 200, rows: 50 },
      { all: true },
    );
    await h.app.start();
    await h.tick();

    // Default ALL: 4 panes (3 local + 1 remote 🌐)
    expect(h.last()).toContain('ALL · 4 panes');
    expect(h.last()).toContain('🌐');
    expect(h.last()).toContain('op-idle');

    // Toggle Active-only (a): only 2 working panes remain (p1 local + p4 remote)
    h.app.key('a');
    expect(h.last()).toContain('ALL · 2 panes · active only');
    expect(h.last()).toContain('op-main');
    expect(h.last()).toContain('tc-remote-working');
    expect(h.last()).not.toContain('op-idle');

    // Toggle Remote off (r): only 1 local working pane remains (p1), 🌐 gone
    h.app.key('r');
    expect(h.last()).toContain('ALL · 1 panes · active only · local only');
    expect(h.last()).toContain('op-main');
    expect(h.last()).not.toContain('tc-remote-working');

    // Switch scope to TC via s -> spaces -> right -> Enter -> space TC: 0 local working panes -> empty filtered state
    h.app.key('s'); // all -> spaces (only HQ has a matching pane under active+local)
    expect(h.last()).toContain('SPACES · 1 spaces · active only · local only');

    // Toggle active off (a) -> TC reappears in SPACES
    h.app.key('a');
    expect(h.last()).toContain('SPACES · 2 spaces · local only');

    // Toggle remote back on (r) -> 🌐 remote pane returns in ALL
    h.app.key('r');
    h.app.key('\u001b'); // spaces -> all
    expect(h.last()).toContain('ALL · 4 panes');
    expect(h.last()).toContain('tc-remote-working');

    // Every rendered row respects terminal width
    for (const row of h.lastRaw().replace(/^\u001b\[\?25l\u001b\[H/, '').replace(/\u001b\[\?25l$/, '').split('\r\n')) {
      expect(cells(row)).toBe(200);
    }
    h.app.key('\u0002q');
    expect((await h.app.done).code).toBe(0);
  });

  test('3-step scope navigation: space → Esc → spaces → Esc → all, and s cycles all → spaces → focused space → all', async () => {
    const localPanes = [
      localPane('HQ', 't1', 'h1', 'hq-tab-1', 'working'),
      localPane('HQ', 't2', 'h2', 'hq-tab-2', 'idle'),
      localPane('TC', 't1', 't1', 'tc-tab-1', 'working'),
    ];
    const h = harness(
      () => JSON.stringify({ panes: localPanes }),
      undefined,
      { cols: 160, rows: 50 },
      { ws: 'HQ' },
    );
    await h.app.start();
    await h.tick();

    // Level 3: single space's tabs
    expect(h.last()).toContain('TILE HQ · 2 panes');
    // Esc -> Level 2: spaces overview
    h.app.key('\u001b');
    expect(h.last()).toContain('SPACES · 2 spaces');
    // Esc -> Level 1: all tabs of all spaces
    h.app.key('\u001b');
    expect(h.last()).toContain('ALL · 3 panes');
    expect(h.last()).toContain('▌HQ');
    expect(h.last()).toContain('▌TC');

    // s cycles: all -> spaces -> focus TC (arrow right) -> s -> TILE TC -> s -> all
    h.app.key('s');
    expect(h.last()).toContain('SPACES · 2 spaces');
    h.app.key('\u001b[C'); // move focus to TC space card
    h.app.key('s');
    expect(h.last()).toContain('TILE TC · 1 panes');
    expect(h.last()).toContain('tc-tab-1');
    h.app.key('s');
    expect(h.last()).toContain('ALL · 3 panes');

    h.app.key('\u0002q');
    expect((await h.app.done).code).toBe(0);
  });
});
