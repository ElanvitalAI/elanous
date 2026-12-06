// DESKTOP-CELL-LAYOUT-POLICY (대표 12-06 12:5x · DESKTOP-SHELL-REDESIGN §4e ①) — sim scene over the REAL policy file
// (graphs/policies/desktop-layout.yaml) and the REAL pure rules (src/maturity/desktop-cell-layout.ts).
// Done-when: 2560 / 1440 / 1024 × 1 / 4 / 6 cells × browser closed (default) / open: one focus cell + a strip; ≤ 1024 the
//            strip is a tab bar; nothing overlaps and every cell is either placed, in the strip, or absent with a reason.
// Done-when: a ⚠ cell floats to the top of the strip and keeps its mini preview when the strip has to fold cells.
// Done-when: an empty browser makes no cell; its first page takes the focus slot (2560 = dual focus with the cell that
//            asked · 1440 = browser focus and that cell heads the strip); ⇧⌘O pop-out removes it and docking brings it back.
// Done-when: an agent driving the browser pins left (2560) / heads the strip (1440) and the focus goes back when it stops.
// Done-when: ⌘⇧G grid = 3 × 2 at 2560 · 2 × 2 (+ the rest in the strip) at 1440 · focus + strip at 1024.
// Done-when: dragged sizes are clamped to the policy, and a restart restores cells · focus · sizes · view per project.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  cellLayout, cellLayoutLogLine, closeCell, defaultCellState, endDriving, focusCell, openCell, parseDesktopCellLayout,
  readCellState, setCellSizes, startDriving, toggleGrid, updateCell, writeCellState,
  type CellKind, type CellLayout, type CellState, type DesktopCellLayoutPolicy,
} from '../../../maturity/desktop-cell-layout.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const HEIGHT = 1400;

function mintFactory(): (kind: CellKind) => string {
  let n = 0;
  return (kind) => `${kind}-${++n}`;
}

/** Every placed rect stays inside the window and no two overlap (sidebar, slots, strip). */
function geometryProblems(layout: CellLayout, width: number, height: number): string[] {
  const rects = [
    ...(layout.sidebar ? [{ id: 'sidebar', ...layout.sidebar }] : []),
    ...layout.slots,
    ...(layout.strip ? [{ id: 'strip', ...layout.strip }] : []),
  ];
  const out: string[] = [];
  for (const r of rects) if (r.x < 0 || r.y < 0 || r.x + r.w > width + 1 || r.y + r.h > height + 1 || r.w <= 0 || r.h <= 0) out.push(`${r.id} outside`);
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i]!; const b = rects[j]!;
    if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1) out.push(`${a.id}×${b.id}`);
  }
  return out;
}

/** Each cell exactly once: placed, in the strip, or absent. */
function accounted(state: CellState, layout: CellLayout): boolean {
  const seen = [...layout.slots.map((s) => s.id), ...(layout.strip?.items.map((i) => i.id) ?? []), ...layout.absent.map((a) => a.id)];
  return seen.length === state.cells.length && new Set(seen).size === seen.length && state.cells.every((c) => seen.includes(c.id));
}

function withCells(policy: DesktopCellLayoutPolicy, count: number): CellState {
  const mint = mintFactory();
  let s = defaultCellState(policy, mint);
  for (let i = 1; i < count; i++) { const id = mint('terminal'); s = openCell(s, { id, kind: 'terminal', terminalId: `split-${id}`, launcher: 'shell' }, policy); }
  return focusCell(s, s.cells[0]!.id); // the chat keeps the focus
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'DESKTOP-CELL-LAYOUT-POLICY',
  title: 'Every cell (chat · terminal · browser · files) placed by one policy: focus cell + status strip · ⚠ float · dual focus · grid · restore',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    const policy = parseDesktopCellLayout(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));

    // 1 · the default: one chat cell, nothing else — it fills the content, no strip, the browser panel closed.
    for (const width of [2560, 1440, 1024]) {
      const s = defaultCellState(policy, mintFactory());
      const l = cellLayout(policy, s, width, HEIGHT);
      check(`default ${width}: one chat cell fills the content`, { slots: l.slots.map((x) => `${x.role}:${x.kind}`), w: l.slots[0]!.w, strip: l.stripAs, geometry: geometryProblems(l, width, HEIGHT) },
        { slots: ['focus:chat'], w: width - policy.sidebar.widthPx, strip: 'none', geometry: [] });
    }

    // 2 · 1 / 4 / 6 cells × 2560 / 1440 / 1024 — focus share, strip column or tabs, every cell accounted for.
    const focusShare: Record<string, string> = {};
    for (const count of [1, 4, 6]) for (const width of [2560, 1440, 1024]) {
      const s = withCells(policy, count);
      const l = cellLayout(policy, s, width, HEIGHT);
      check(`${count} cells @ ${width}: geometry clean · all accounted`, { geometry: geometryProblems(l, width, HEIGHT), accounted: accounted(s, l), focus: l.slots[0]?.kind }, { geometry: [], accounted: true, focus: 'chat' });
      focusShare[`${count}@${width}`] = `${l.stripAs}:${Math.round((l.slots[0]!.w / (width - (l.sidebar?.w ?? 0))) * 100)}%`;
    }
    check('focus share and strip form by width', focusShare, {
      '1@2560': 'none:100%', '1@1440': 'none:100%', '1@1024': 'none:100%',
      '4@2560': 'column:58%', '4@1440': 'column:58%', '4@1024': 'tabs:100%',
      '6@2560': 'column:58%', '6@1440': 'column:58%', '6@1024': 'tabs:100%',
    });

    // 3 · ⚠ float: the last-opened terminal starts waiting for the person → top of the strip, and it keeps its mini preview
    //     when a short window folds the strip.
    {
      let s = withCells(policy, 6);
      const waiting = s.cells.at(-1)!.id;
      s = updateCell(s, waiting, { attention: true });
      const tall = cellLayout(policy, s, 1440, HEIGHT);
      const short = cellLayout(policy, s, 1440, 300);
      check('⚠ cell floats to the top of the strip', tall.strip!.items[0], { id: waiting, kind: 'terminal', attention: true, pinned: false, mode: 'mini', previewLines: policy.strip.previewLines });
      check('short window folds the strip but keeps the ⚠ mini', {
        first: short.strip!.items[0]!.id, firstMode: short.strip!.items[0]!.mode,
        minis: short.strip!.items.filter((i) => i.mode === 'mini').length, rows: short.strip!.items.filter((i) => i.mode === 'row').length,
      }, { first: waiting, firstMode: 'mini', minis: 1, rows: 4 });
      check('log line names the ⚠ count', cellLayoutLogLine(tall), '[desktop] cells view=focus slots=focus:chat strip=column:5(mini 5, ⚠ 1) absent=none');
      const cleared = cellLayout(policy, updateCell(s, waiting, { attention: false }), 1440, HEIGHT);
      check('⚠ cleared → back in its usual place', cleared.strip!.items.map((i) => i.attention), [false, false, false, false, false]);
    }

    // 4 · the browser: an empty browser makes no cell; the first page takes the focus slot.
    {
      let s = withCells(policy, 4);
      s = openCell(s, { id: 'browser-b', kind: 'browser', empty: true }, policy);
      const empty = cellLayout(policy, s, 2560, HEIGHT);
      check('empty browser = no cell', { absent: empty.absent, focus: empty.slots.map((x) => x.kind) }, { absent: [{ id: 'browser-b', why: 'empty-browser' }], focus: ['chat'] });
      s = updateCell(s, 'browser-b', { empty: false });
      const wide = cellLayout(policy, s, 2560, HEIGHT);
      const left = wide.slots[0]!; const right = wide.slots[1]!;
      check('2560: dual focus — the asking chat left, the browser right', {
        roles: wide.slots.map((x) => `${x.role}:${x.kind}`),
        leftShare: Math.round((left.w / (left.w + right.w)) * 100),
        stripItems: wide.strip!.items.length, geometry: geometryProblems(wide, 2560, HEIGHT), accounted: accounted(s, wide),
      }, { roles: ['dual-left:chat', 'dual-right:browser'], leftShare: 42, stripItems: 3, geometry: [], accounted: true });
      const mid = cellLayout(policy, s, 1440, HEIGHT);
      check('1440: browser focus, the asking chat heads the strip', { roles: mid.slots.map((x) => `${x.role}:${x.kind}`), head: mid.strip!.items[0]!.kind }, { roles: ['focus:browser'], head: 'chat' });
      const narrow = cellLayout(policy, s, 1024, 800);
      check('1024: browser focus with a tab bar', { roles: narrow.slots.map((x) => x.role), strip: narrow.stripAs, tabs: narrow.strip!.items.length, geometry: geometryProblems(narrow, 1024, 800) },
        { roles: ['focus'], strip: 'tabs', tabs: 4, geometry: [] });
      // ⇧⌘O pop-out: the browser cell leaves the layout, the chat takes the focus back.
      const popped = updateCell(s, 'browser-b', { poppedOut: true });
      const pl = cellLayout(policy, popped, 2560, HEIGHT);
      check('pop-out removes the browser cell', { slots: pl.slots.map((x) => `${x.role}:${x.kind}`), absent: pl.absent, accounted: accounted(popped, pl) },
        { slots: ['focus:chat'], absent: [{ id: 'browser-b', why: 'popped-out' }], accounted: true });
      const docked = cellLayout(policy, updateCell(popped, 'browser-b', { poppedOut: false }), 2560, HEIGHT);
      check('dock back: the browser is a cell again (in the strip)', docked.strip!.items.some((i) => i.id === 'browser-b'), true);
      const closed = closeCell(s, 'browser-b');
      check('closing the browser cell: dual focus ends, chat focus', cellLayout(policy, closed, 2560, HEIGHT).slots.map((x) => x.role), ['focus']);
    }

    // 5 · an agent drives the browser: pinned left (2560) / heads the strip (1440); the focus goes back when it stops.
    {
      let s = withCells(policy, 4);
      const agent = s.cells[2]!.id;
      s = openCell(s, { id: 'browser-d', kind: 'browser', empty: true }, policy);
      const before = s.focus;
      s = startDriving(s, agent, 'browser-d');
      const wide = cellLayout(policy, s, 2560, HEIGHT);
      check('driving @ 2560: the agent pins left of the browser', wide.slots.map((x) => `${x.role}:${x.id}`), [`dual-left:${agent}`, 'dual-right:browser-d']);
      const mid = cellLayout(policy, s, 1440, HEIGHT);
      check('driving @ 1440: the agent heads the strip, pinned', { focus: mid.slots[0]!.id, head: mid.strip!.items[0]!.id, pinned: mid.strip!.items[0]!.pinned }, { focus: 'browser-d', head: agent, pinned: true });
      const attention = updateCell(s, s.cells[1]!.id, { attention: true });
      check('a ⚠ cell still goes above the pinned driver', cellLayout(policy, attention, 1440, HEIGHT).strip!.items.slice(0, 2).map((i) => i.id), [s.cells[1]!.id, agent]);
      s = endDriving(s);
      const after = cellLayout(policy, s, 2560, HEIGHT);
      check('driving ends: the focus goes back', { focus: after.slots.map((x) => `${x.role}:${x.id}`), driving: s.driving }, { focus: [`focus:${before}`], driving: null });
    }

    // 6 · ⌘⇧G grid by width.
    {
      const six = toggleGrid(withCells(policy, 6));
      const g2560 = cellLayout(policy, six, 2560, HEIGHT);
      const g1440 = cellLayout(policy, six, 1440, HEIGHT);
      const g1024 = cellLayout(policy, six, 1024, HEIGHT);
      const shape = (l: CellLayout): string => {
        const xs = new Set(l.slots.map((x) => x.x)); const ys = new Set(l.slots.map((x) => x.y));
        return `${l.view} ${xs.size}x${ys.size}+${l.strip?.items.length ?? 0}`;
      };
      check('grid: 3×2 @ 2560 · 2×2 + 2 @ 1440 · focus @ 1024', [shape(g2560), shape(g1440), g1024.view], ['grid 3x2+0', 'grid 2x2+2', 'focus']);
      check('grid geometry clean', [geometryProblems(g2560, 2560, HEIGHT), geometryProblems(g1440, 1440, HEIGHT)], [[], []]);
      check('grid of 4 @ 2560 is 2×2', shape(cellLayout(policy, toggleGrid(withCells(policy, 4)), 2560, HEIGHT)), 'grid 2x2+0');
      const waiting = updateCell(six, six.cells[5]!.id, { attention: true });
      check('grid @ 1440 keeps the ⚠ cell in the grid', cellLayout(policy, waiting, 1440, HEIGHT).slots.some((x) => x.id === six.cells[5]!.id), true);
    }

    // 7 · dragged sizes clamp to the policy; a restart restores per project.
    {
      let s = withCells(policy, 4);
      s = setCellSizes(s, policy, { focusRatio: 0.95, driverRatio: 0.2 });
      check('dragged sizes clamp to the policy', s.sizes, { focusRatio: policy.focus.maxRatio, driverRatio: policy.dualFocus.minDriverRatio });
      s = setCellSizes(s, policy, { focusRatio: 0.66 });
      s = focusCell(s, s.cells[3]!.id);
      s = toggleGrid(s);
      const restored = readCellState(writeCellState(updateCell(s, s.cells[1]!.id, { attention: true })), policy, mintFactory());
      check('restart restores cells · focus · sizes · view (attention is live, not kept)', {
        cells: restored.cells.map((c) => c.id), focus: restored.focus, sizes: restored.sizes, view: restored.view, attention: restored.cells.some((c) => c.attention),
      }, { cells: s.cells.map((c) => c.id), focus: s.cells[3]!.id, sizes: { focusRatio: 0.66, driverRatio: policy.dualFocus.minDriverRatio }, view: 'grid', attention: false });
      check('a broken memory falls back to the default chat cell', readCellState('{"cells":[{"id":"../x","kind":"tv"}]}', policy, mintFactory()).cells.map((c) => c.kind), ['chat']);
      check('a popped-out browser stays out after a restart', readCellState(writeCellState(updateCell(openCell(s, { id: 'browser-r', kind: 'browser' }, policy), 'browser-r', { poppedOut: true })), policy, mintFactory()).cells.find((c) => c.id === 'browser-r')?.poppedOut, true);
    }

    // 8 · the policy refuses a broken file.
    {
      const raw = parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')) as Record<string, any>;
      const broken = (mutate: (doc: Record<string, any>) => void): string => {
        const doc = structuredClone(raw); mutate(doc);
        try { parseDesktopCellLayout(doc); return 'accepted'; } catch (error) { return (error as Error).message; }
      };
      check('policy refuses broken values', [
        broken((d) => { d.focus.ratio = 0.9; }),
        broken((d) => { d.grid.columns = [{ min_window_px: 1200, columns: 2 }]; }),
        broken((d) => { d.collapse_priority = ['terminal', 'chat', 'browser', 'files']; }),
      ], [
        'desktop-layout policy: focus.ratio must sit between focus.min_ratio and focus.max_ratio',
        'desktop-layout policy: grid.columns must end with a min_window_px: 0 row (the catch-all)',
        'desktop-layout policy: collapse_priority must name «attention»',
      ]);
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
