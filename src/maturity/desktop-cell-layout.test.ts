import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appFrameAllow, appFrameSandbox, stripItemRects, toggleGrid, cellLayout, cellStateStorageKey, defaultCellState, endDriving, focusCell, gridColumnsFor, desktopLayoutFindings, openCell, parseDesktopCellLayout, readCellState, reconcileNativeCells, startDriving, BROWSER_CELL_ID, writeCellState, type CellKind } from './desktop-cell-layout';

const policy = parseDesktopCellLayout(parse(readFileSync(join(import.meta.dir, '../../graphs/policies/desktop-layout.yaml'), 'utf8')));
const mint = (): ((k: CellKind) => string) => { let n = 0; return (k) => `${k}-${++n}`; };

describe('desktop cell layout policy', () => {
  test('grid columns follow the window width (2560 → 3 · 1440 → 2 · 1024 → 1)', () => {
    expect([2560, 1440, 1024].map((w) => gridColumnsFor(policy, w))).toEqual([3, 2, 1]);
  });

  test('a new cell takes the focus; an empty browser does not; the limit holds', () => {
    const m = mint();
    let s = defaultCellState(policy, m);
    s = openCell(s, { id: 'terminal-a', kind: 'terminal' }, policy);
    expect(s.focus).toBe('terminal-a');
    s = openCell(s, { id: 'browser-a', kind: 'browser', empty: true }, policy);
    expect(s.focus).toBe('terminal-a');
    for (let i = 0; i < policy.cells.maxCells + 2; i++) s = openCell(s, { id: `t-${i}`, kind: 'terminal' }, policy);
    expect(s.cells.length).toBe(policy.cells.maxCells);
  });

  test('no cells left → an empty centre (the picker shows), never a throw', () => {
    const s = { ...defaultCellState(policy, mint()), cells: [], focus: null };
    const l = cellLayout(policy, s, 1440, 900);
    expect([l.slots.length, l.stripAs]).toEqual([0, 'none']);
  });

  test('the sidebar folds below its window width', () => {
    const s = defaultCellState(policy, mint());
    expect(cellLayout(policy, s, policy.sidebar.hideBelowWindowPx - 1, 700).sidebar).toBeNull();
    expect(cellLayout(policy, s, policy.sidebar.hideBelowWindowPx, 700).sidebar?.w).toBe(policy.sidebar.widthPx);
  });

  test('while an agent drives the pin holds; a pick during the drive is where the focus goes after', () => {
    const m = mint();
    let s = defaultCellState(policy, m);
    s = openCell(s, { id: 'agent', kind: 'terminal', terminalId: 'split-a', launcher: 'claude' }, policy);
    s = openCell(s, { id: 'other', kind: 'terminal', terminalId: 'split-o', launcher: 'shell' }, policy);
    s = openCell(s, { id: 'web', kind: 'browser', empty: true }, policy);
    const before = s.focus;
    s = startDriving(s, 'agent', 'web');
    expect(endDriving(s).focus).toBe(before);
    s = focusCell(s, 'other');
    s = focusCell(s, 'agent');
    // The pin holds through the person's clicks; the last pick waits for the end of the drive.
    expect(cellLayout(policy, s, 2560, 1400).slots.map((x) => `${x.role}:${x.id}`)).toEqual(['dual-left:agent', 'dual-right:web']);
    expect(cellLayout(policy, s, 1440, 1400).strip!.items[0]).toMatchObject({ id: 'agent', pinned: true });
    expect(endDriving(s).focus).toBe('other');
  });

  test('a picker terminal with no PTY id yet survives a restart', () => {
    const restored = readCellState(JSON.stringify({ cells: [{ id: 'chat-1', kind: 'chat' }, { id: 't1', kind: 'terminal', launcher: null }], focus: 't1' }), policy, mint());
    expect(restored.cells.map((c) => [c.id, c.terminalId ?? null, c.launcher ?? null])).toEqual([['chat-1', null, null], ['t1', null, null]]);
    expect(restored.focus).toBe('t1');
  });

  test('a memory with only an empty / popped-out browser restores the default chat in front of it', () => {
    const restored = readCellState(JSON.stringify({ cells: [{ id: 'b1', kind: 'browser', empty: true }, { id: 'b2', kind: 'browser', poppedOut: true }], focus: 'b1' }), policy, mint());
    expect(restored.cells.map((c) => c.kind)).toEqual(['chat', 'browser', 'browser']);
    expect(cellLayout(policy, restored, 1440, 900).slots.map((x) => x.kind)).toEqual(['chat']);
  });

  test('memory key per project (none without one) round-trips', () => {
    expect(cellStateStorageKey(policy, ' p1 ')).toBe(`${policy.cells.storageKey}.p1`);
    expect(cellStateStorageKey(policy, null)).toBe(`${policy.cells.storageKey}.none`);
    const s = openCell(defaultCellState(policy, mint()), { id: 't1', kind: 'terminal', terminalId: 'split-1', launcher: 'codex' }, policy);
    expect(readCellState(writeCellState(s), policy, mint()).cells).toEqual(s.cells);
  });

  test('a window shorter than the tab bar answers no negative size', () => {
    let s = defaultCellState(policy, mint());
    s = openCell(s, { id: 't1', kind: 'terminal', terminalId: 'split-1', launcher: 'shell' }, policy);
    const l = cellLayout(policy, s, 700, 10);
    expect(l.slots.every((x) => x.w >= 0 && x.h >= 0) && (l.strip?.h ?? 0) >= 0).toBe(true);
  });

  test('mini strip items carry the preview line count; rows carry none', () => {
    let s = defaultCellState(policy, mint());
    for (let i = 0; i < 6; i++) s = openCell(s, { id: `t${i}`, kind: 'terminal', terminalId: `split-${i}`, launcher: 'shell' }, policy);
    s = focusCell(s, 'chat-1');
    const items = cellLayout(policy, s, 1440, 300).strip!.items;
    expect(items.map((i) => i.previewLines)).toEqual(items.map((i) => (i.mode === 'mini' ? policy.strip.previewLines : 0)));
    expect(items.some((i) => i.mode === 'row')).toBe(true);
  });

  test('grid on a wide window but a narrow centre folds columns to fit (200 px centre, 5 cells → focus view)', () => {
    let s = defaultCellState(policy, mint());
    for (let i = 0; i < 4; i++) s = openCell(s, { id: `t${i}`, kind: 'terminal', terminalId: `split-${i}`, launcher: 'shell' }, policy);
    s = toggleGrid(s);
    const tiny = cellLayout(policy, s, 200, 800, { sidebar: false, windowWidth: 1440 });
    expect(tiny.view).toBe('focus');
    expect(tiny.slots.every((x) => x.w >= 0 && x.x + x.w <= 200)).toBe(true);
    const mid = cellLayout(policy, s, 700, 800, { sidebar: false, windowWidth: 2560 });
    expect(mid.slots.every((x) => x.w >= policy.strip.minPx && x.x + x.w <= 700)).toBe(true);
    expect(mid.strip ? mid.strip.x + mid.strip.w <= 700 : true).toBe(true);
  });

  test('a short strip keeps every folded cell inside it (100 px, 8 cells)', () => {
    let s = defaultCellState(policy, mint());
    for (let i = 0; i < 8; i++) s = openCell(s, { id: `t${i}`, kind: 'terminal', terminalId: `split-${i}`, launcher: 'shell' }, policy);
    s = focusCell(s, 'chat-1');
    const l = cellLayout(policy, s, 1180, 100, { sidebar: false, windowWidth: 1440 });
    const rects = stripItemRects(policy, l);
    expect(rects.length).toBe(8);
    expect(rects.every((r) => r.y >= 0 && r.y + r.h <= 100 + 0.001)).toBe(true);
  });

  test('a different terminal taking the wheel mid-drive is re-pinned beside the browser; stopping goes back to what was before the first driver', () => {
    let s = defaultCellState(policy, mint());
    s = openCell(s, { id: 'a', kind: 'terminal', terminalId: 'split-a', launcher: 'shell' }, policy);
    s = openCell(s, { id: 'b', kind: 'terminal', terminalId: 'split-b', launcher: 'shell' }, policy);
    s = focusCell(s, 'chat-1');
    const native = (driver: string, driving = true) => ({ browser: { open: true, poppedOut: false, driving, title: '', driver }, files: { open: false } });
    s = reconcileNativeCells(s, native('split-a'), policy, 'chat-1');
    expect([s.focus, s.companion, s.driving?.agent]).toEqual([BROWSER_CELL_ID, 'a', 'a']);
    s = reconcileNativeCells(s, native('split-b'), policy, 'chat-1');
    expect([s.focus, s.companion, s.driving?.agent]).toEqual([BROWSER_CELL_ID, 'b', 'b']);
    expect(reconcileNativeCells(s, native('split-b'), policy, 'chat-1')).toBe(s);
    const before = s.driving?.before;
    s = reconcileNativeCells(s, native('', false), policy, 'chat-1');
    expect(s.driving).toBeNull();
    expect({ focus: s.focus, companion: s.companion }).toEqual({ focus: before!.focus, companion: before!.companion });
  });
});

describe('app cells (DESKTOP-APPS-FIND-RUN)', () => {
  test('an app cell is remembered with its app; one that does not say what to run, or runs off https, is dropped', () => {
    const m = mint();
    const app = { id: 'photo-booth', name: 'Photo Booth', entry: 'https://photo-booth--kd.elanous.app/', allow: ['camera'] };
    const state = openCell(defaultCellState(policy, m), { id: 'app-1', kind: 'app', app }, policy);
    const back = readCellState(writeCellState(state), policy, mint());
    expect(back.cells.find((c) => c.kind === 'app')).toEqual({ id: 'app-1', kind: 'app', app });
    const raw = JSON.parse(writeCellState(state));
    raw.cells.push({ id: 'app-2', kind: 'app' }, { id: 'app-3', kind: 'app', app: { ...app, id: 'x', entry: 'javascript:alert(1)' } });
    expect(readCellState(JSON.stringify(raw), policy, mint()).cells.map((c) => c.id)).toEqual(state.cells.map((c) => c.id));
  });
});

test('an app frame gets the devices allowed and every other device explicitly off', () => {
  expect(appFrameAllow(['camera'])).toBe("camera; microphone 'none'");
  expect(appFrameAllow([])).toBe("camera 'none'; microphone 'none'");
});

test('an app on the page origin never gets allow-same-origin', () => {
  // Only under the desktop frame guard (navigations and redirects never land on the shell's origin) does an app keep its origin.
  expect(appFrameSandbox('https://photo-booth--kd.elanous.app/', 'https://app.elanous.local', true)).toContain('allow-same-origin');
  expect(appFrameSandbox('https://photo-booth--kd.elanous.app/', 'https://app.elanous.local', false)).not.toContain('allow-same-origin');
  expect(appFrameSandbox('https://app.elanous.local/evil', 'https://app.elanous.local', true)).not.toContain('allow-same-origin');
  expect(appFrameSandbox('https://app.elanous.local/evil', 'https://app.elanous.local')).not.toContain('allow-same-origin');
  expect(appFrameSandbox('not a url', 'https://app.elanous.local')).not.toContain('allow-same-origin');
});

test('the immune catalogue registers the desktop layout antigen family', () => {
  const immune = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/immune.yaml'), 'utf8'));
  expect(immune.antigens.filter(({ id }: { id: string }) => id.startsWith('desktop.layout.')).map(({ id }: { id: string }) => id))
    .toEqual(['desktop.layout.mode-mixed', 'desktop.layout.panel-overflow', 'desktop.layout.app-too-small']);
});

test('browser-full exposes only the regions that violate its contract', () => {
  const minimum = { app: policy.focus.minPx, panel: policy.strip.minPx };
  const content = { width: minimum.app + minimum.panel, height: policy.strip.miniHeightPx };
  const app = { x: 0, y: 0, ...content };
  const clean = { browserFull: true, exposedRegions: [], content, app, panels: {}, minimum };
  expect(desktopLayoutFindings(clean)).toEqual([]);
  expect(desktopLayoutFindings({ ...clean, exposedRegions: ['knowledge'] })).toEqual([
    { antigen: 'layout.mode-mixed', cause: 'side-visible', evidence: ['knowledge'] },
  ]);
});

test('a native cell view outside the content is an overflow; a cell under the full browser is not a mode mix', () => {
  const minimum = { app: policy.focus.minPx, panel: policy.strip.minPx };
  const content = { width: minimum.app + minimum.panel, height: policy.strip.miniHeightPx };
  const app = { x: 0, y: 0, ...content };
  const browser = { x: 0, y: 0, width: content.width, height: content.height };
  const clean = { browserFull: true, exposedRegions: [], content, app, panels: {}, cells: { browser }, minimum };
  expect(desktopLayoutFindings(clean)).toEqual([]);
  expect(desktopLayoutFindings({ ...clean, browserFull: false, cells: { files: { ...browser, x: 1 } } })).toEqual([
    { antigen: 'layout.panel-overflow', cause: 'outside-content', evidence: [`cell.files ${JSON.stringify({ ...browser, x: 1 })}`] },
  ]);
});

test('odd grid dimensions share pixel edges without overlap or overflow', () => {
  let s = defaultCellState(policy, mint());
  for (let i = 0; i < 3; i++) s = openCell(s, { id: `odd-${i}`, kind: 'terminal' }, policy);
  const l = cellLayout(policy, toggleGrid(s), 1201, 801, { sidebar: false });
  expect(l.slots.map(({ x, y, w, h }) => [x, y, w, h])).toEqual([
    [0, 0, 601, 401], [601, 0, 600, 401], [0, 401, 601, 400], [601, 401, 600, 400],
  ]);
});
