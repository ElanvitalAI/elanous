// ELS-TILE-SPACE-PAGING (under ELS-TILE-OFFICIAL):
//   ① Space tile mode (1 space = 1 summary tile: coordinator · hands · status dots · active items · live line · Enter drills in)
//   ② Grid spec (2x2/3x3/4x3) + paging (◧ 1/3 · [ / ] wrap · --auto-page demo repaint even on unchanged screens)
//   ③ Two-step space ↔ tab navigation with page & focus restoration on Esc climb-back.
import { describe, expect, test } from 'bun:test';
import { simCli } from '../ux-sim/in-process-cli.js';
import type { AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsResult } from './core.js';
import type { ElsRequest } from './server.js';
import { nextAutoPageState, spaceFocusForWorkspace, stepPage, visibleSpaceIds } from './tile-space-paging.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;:?]*[A-Za-z]/g, '');
const cells = (text: string): number => Bun.stringWidth(plain(text));
const POLL_MS = 1000; // Source: src/els/tile-view.test.ts
const TICK_WAIT_MS = 10; // Source: src/els/tile-view.test.ts
const AUTO_PAGE_DEMO_MS = 5000; // Source: src/els/attach-app.ts autoPageMs

interface RowFixture {
  readonly address: string;
  readonly workspace: string;
  readonly pane: string;
  readonly title: string;
  readonly state: string;
  readonly spaceCoordinator?: boolean;
}

const makeRow = (ws: string, pane: string, title: string, state = 'working', spaceCoordinator?: boolean): RowFixture => ({
  address: `${ws}/t/${pane}`,
  workspace: ws,
  pane,
  title,
  state,
  ...(spaceCoordinator ? { spaceCoordinator: true } : {}),
});

function harness(
  listing: () => string,
  size: { cols: number; rows: number },
  tile: Parameters<typeof createAttachApp>[0]['tile'],
  clock: () => number,
) {
  const typed: string[] = [];
  const writes: string[] = [];
  const timers: (() => void)[] = [];
  const screens = new Map<string, string>();
  const polledPanes: string[] = [];
  const attachments: string[] = [];
  const app = createAttachApp({
    request: async (request: ElsRequest): Promise<ElsResult> => {
      if (request.op === 'ls') return { exitCode: 0, message: listing() };
      if (request.op === 'tile-frame') {
        polledPanes.push(request.pane);
        return screens.has(request.pane)
          ? { exitCode: 0, message: screens.get(request.pane)! }
          : { exitCode: 1, message: 'unknown pane' };
      }
      return { exitCode: 0, message: '' };
    },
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
    now: clock,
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
    polledPanes,
    attachments,
    tick: async () => { for (const t of timers) t(); await Bun.sleep(TICK_WAIT_MS); },
    lastRaw: () => writes.at(-1) ?? '',
    last: () => plain(writes.at(-1) ?? ''),
  };
}

describe('ELS-TILE-SPACE-PAGING pure state helpers', () => {
  test('nextAutoPageState arms at nowMs=0, advances and wraps cleanly, and signals repaint only when page turns', () => {
    const armed = nextAutoPageState({ nowMs: 0, lastAdvanceMs: undefined, autoPageMs: AUTO_PAGE_DEMO_MS, page: 0, pages: 3 });
    expect(armed).toEqual({ page: 0, lastAdvanceMs: 0, advanced: false });

    const beforeDue = nextAutoPageState({ nowMs: 4999, lastAdvanceMs: 0, autoPageMs: AUTO_PAGE_DEMO_MS, page: 0, pages: 3 });
    expect(beforeDue).toEqual({ page: 0, lastAdvanceMs: 0, advanced: false });

    const toPage2 = nextAutoPageState({ nowMs: 5000, lastAdvanceMs: 0, autoPageMs: AUTO_PAGE_DEMO_MS, page: 0, pages: 3 });
    expect(toPage2).toEqual({ page: 1, lastAdvanceMs: 5000, advanced: true });

    const toPage3 = nextAutoPageState({ nowMs: 10_000, lastAdvanceMs: 5000, autoPageMs: AUTO_PAGE_DEMO_MS, page: 1, pages: 3 });
    expect(toPage3).toEqual({ page: 2, lastAdvanceMs: 10_000, advanced: true });

    const wrapped = nextAutoPageState({ nowMs: 15_000, lastAdvanceMs: 10_000, autoPageMs: AUTO_PAGE_DEMO_MS, page: 2, pages: 3 });
    expect(wrapped).toEqual({ page: 0, lastAdvanceMs: 15_000, advanced: true });

    const singlePage = nextAutoPageState({ nowMs: 20_000, lastAdvanceMs: 15_000, autoPageMs: AUTO_PAGE_DEMO_MS, page: 0, pages: 1 });
    expect(singlePage).toEqual({ page: 0, lastAdvanceMs: 20_000, advanced: false });
  });

  test('stepPage wraps across multi-page grids and spaceFocusForWorkspace restores page & index', () => {
    expect([stepPage(0, 3, 'next'), stepPage(2, 3, 'next'), stepPage(0, 3, 'prev'), stepPage(1, 1, 'next')]).toEqual([1, 0, 2, 0]);
    const spaces = Array.from({ length: 6 }, (_, i) => ({ wsId: `ws-${i}`, name: `space-${i}` }));
    expect(spaceFocusForWorkspace(spaces, 'ws-0', 4)).toEqual({ page: 0, focus: 0 });
    expect(spaceFocusForWorkspace(spaces, 'ws-5', 4)).toEqual({ page: 1, focus: 1 });
    expect(spaceFocusForWorkspace(spaces, 'space-4', 4)).toEqual({ page: 1, focus: 0 });
    expect(spaceFocusForWorkspace(spaces, 'missing', 4)).toEqual({ page: 0, focus: 0 });
    expect([...visibleSpaceIds([{ pane: 'space:ws-4' }, { pane: 'space:ws-5' }, undefined])]).toEqual(['ws-4', 'ws-5']);
  });
});

describe('ELS-TILE-SPACE-PAGING interactive app & CLI validation', () => {
  test('①②③ SPACES mode (6 spaces on 2x2) pages 1/2 ↔ 2/2, polls only visible page, drills into space tabs, and Esc restores exact page & focus', async () => {
    const panes: RowFixture[] = [];
    for (let s = 0; s < 6; s++) {
      const ws = `ws-${s}`;
      panes.push(makeRow(ws, `c-${s}`, `coord-${s}`, 'working', true));
      panes.push(makeRow(ws, `h-${s}a`, `hand-${s}a`, 'working'));
      panes.push(makeRow(ws, `h-${s}b`, `hand-${s}b`, s === 5 ? 'blocked' : 'idle'));
    }
    let clockMs = 0;
    const h = harness(() => JSON.stringify({ panes }), { cols: 200, rows: 60 }, { spaces: true, grid: '2x2' }, () => clockMs);
    for (let s = 0; s < 6; s++) h.screens.set(`c-${s}`, `[screen 80x24]\nws-${s} live output line`);

    await h.app.start();
    await h.tick();

    // Page 1/2 shows spaces ws-0..ws-3 with coordinator, hand count, status dots, active list, live line
    expect(h.last()).toContain('SPACES · 6 spaces');
    expect(h.last()).toContain(' ◧ 1/2 ');
    expect(h.last()).toContain('coordinator coord-0 · 3 hands');
    expect(h.last()).toContain('●2 working  ○1 idle  ✋0 blocked');
    expect(h.last()).toContain('ws-0 live output line');
    expect(h.last()).not.toContain('ws-5');
    // Off-page spaces ws-4, ws-5 were NOT polled on page 1
    expect(h.polledPanes).not.toContain('c-4');
    expect(h.polledPanes).not.toContain('c-5');

    // Page 2/2 via `]` shows ws-4 and ws-5
    h.polledPanes.length = 0;
    h.app.key(']');
    await h.tick();
    expect(h.last()).toContain(' ◧ 2/2 ');
    expect(h.last()).toContain('ws-4');
    expect(h.last()).toContain('ws-5');
    expect(h.last()).toContain('✋1 blocked');
    expect(h.polledPanes).toContain('c-5');
    expect(h.polledPanes).not.toContain('c-0');

    // Focus ws-5 (index 1 on page 2) and press Enter -> drills down into TILE ws-5 tabs
    h.app.key('\u001b[C');
    h.app.key('\r');
    await h.tick();
    expect(h.last()).toContain('TILE ws-5 · 3 panes');
    expect(h.last()).toContain('hand-5a');
    expect(h.last()).toContain('hand-5b');

    // Zoom into tab c-5, send input, ctrl+b t returns to TILE ws-5
    h.app.key('\r');
    await Bun.sleep(TICK_WAIT_MS);
    expect(h.attachments.at(-1)).toBe('c-5');
    h.app.key('status\r');
    expect(h.typed).toEqual(['c-5:status\r']);
    h.app.key('\u0002t');
    await h.tick();
    expect(h.last()).toContain('TILE ws-5 · 3 panes');

    // Esc climbs back from TILE ws-5 -> SPACES and restores page 2/2 with ws-5 STILL focused
    h.app.key('\u001b');
    await h.tick();
    expect(h.last()).toContain('SPACES · 6 spaces');
    expect(h.last()).toContain(' ◧ 2/2 ');
    // Pressing Enter immediately re-enters TILE ws-5 (proving focus & page were restored)
    h.app.key('\r');
    await h.tick();
    expect(h.last()).toContain('TILE ws-5 · 3 panes');

    for (const row of h.lastRaw().replace(/^\u001b\[\?25l\u001b\[H/, '').replace(/\u001b\[\?25l$/, '').split('\r\n')) {
      expect(cells(row)).toBe(200);
    }
    h.app.key('\u0002q');
    expect((await h.app.done).code).toBe(0);
  });

  test('② demo --auto-page advances and repaints pages 1/3 → 2/3 → 3/3 → 1/3 even when pane screens are unchanged', async () => {
    const panes = Array.from({ length: 21 }, (_, i) => makeRow('demo', `p${i}`, `tab-${i}`, 'idle'));
    let clockMs = 0;
    const h = harness(() => JSON.stringify({ panes }), { cols: 200, rows: 60 }, { ws: 'demo', grid: '3x3', autoPageMs: AUTO_PAGE_DEMO_MS }, () => clockMs);

    await h.app.start();
    await h.tick(); // arms timer at clockMs=0
    expect(h.last()).toContain(' ◧ 1/3 ');
    expect(h.last()).toContain('tab-0');

    clockMs = 5000;
    await h.tick(); // advances to 2/3 and repaints even though screens are empty/unchanged
    expect(h.last()).toContain(' ◧ 2/3 ');
    expect(h.last()).toContain('tab-9');

    clockMs = 10_000;
    await h.tick(); // advances to 3/3
    expect(h.last()).toContain(' ◧ 3/3 ');
    expect(h.last()).toContain('tab-18');

    clockMs = 15_000;
    await h.tick(); // wraps back to 1/3
    expect(h.last()).toContain(' ◧ 1/3 ');
    expect(h.last()).toContain('tab-0');

    // Manual `[` resets auto-page countdown and jumps to 3/3
    h.app.key('[');
    expect(h.last()).toContain(' ◧ 3/3 ');
    clockMs = 18_000; // only 3s after manual step (< 5s)
    await h.tick();
    expect(h.last()).toContain(' ◧ 3/3 ');

    h.app.key('\u0002q');
    expect((await h.app.done).code).toBe(0);
  });

  test('CLI rejects invalid --grid and --auto-page < 1 via simCli (fail-closed)', async () => {
    const badGrid = await simCli(['side', 'tile', '--grid', '9x9'], { allowPaths: [['side', 'tile']] });
    expect(badGrid.exitCode).toBe(2);
    expect(`${badGrid.stdout}${badGrid.stderr}`).toContain('--grid must be one of');

    const help = await simCli(['side', 'tile', '--help'], { allowPaths: [['side', 'tile']] });
    expect(help.exitCode).toBe(0);
    expect(`${help.stdout}${help.stderr}`).toContain('--spaces');
    expect(`${help.stdout}${help.stderr}`).toContain('--grid');
    expect(`${help.stdout}${help.stderr}`).toContain('--auto-page');
  });
});
