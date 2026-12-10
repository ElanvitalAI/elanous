// DESKTOP-BROWSER-FULL (polish goal · Figma xq2JyLt9… Page 1 · 13:45 · 11:75 · 대표 12-08) — sim scene over the REAL cell
// rules (src/maturity/desktop-cell-layout.ts · graphs/policies/desktop-layout.yaml) and the REAL full-view rules
// (src/maturity/desktop-browser-rail.ts) that CellShell runs; the rendered page is proved by CellShell.rail.test.tsx.
// Done-when: the rail's 🌐 → the browser alone fills the whole cell box (every other cell has no slot, none is closed).
// Done-when: main's reports while full fold into the cells but never move the person's focus — Back (or Chat/Terminal)
//            gives the same layout as before; the browser is the same cell (tabs kept by main · no close line).
// Done-when: edges — an empty / not-yet-open browser still fills the box; main's first «closed» answer does not end it;
//            closing or popping out after it showed ends it; a second 🌐 with the browser docked opens nothing new.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { BROWSER_CELL_ID, cellLayout, defaultCellState, openCell, parseDesktopCellLayout, reconcileNativeCells, type CellState } from '../../../maturity/desktop-cell-layout.js';
import { BROWSER_FULL_OFF, browserDocked, browserFullState, browserFullStep, fullRequestId, fullRequestStep, keepCellsWhileFull, railBrowserRequest, type BrowserFull, type FullRequest } from '../../../maturity/desktop-browser-rail.js';
import { parseCellsLine } from '../../../../apps/desktop/src/cell-host.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const CHAT = 'chat-main';
const native = (open: boolean, poppedOut = false) => ({ browser: { open, poppedOut, driving: false, title: '' }, files: { open: false } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-FULL',
  title: 'The rail 🌐 fills the window with the browser alone; Back returns to the mode with the same layout and the same browser',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    const policy = parseDesktopCellLayout(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));
    const W = 1440;
    const H = 860;
    // The person's Terminal mode: two terminals, the second focused.
    let cells: CellState = defaultCellState(policy, (k) => (k === 'chat' ? CHAT : k));
    cells = openCell(cells, { id: 't1', kind: 'terminal', terminalId: 'p1', launcher: 'claude' }, policy);
    cells = openCell(cells, { id: 't2', kind: 'terminal', terminalId: 'p2', launcher: 'shell' }, policy);
    const before = cellLayout(policy, cells, W, H, { sidebar: false, windowWidth: W });
    const beforeFocus = cells.focus;
    let full: BrowserFull = BROWSER_FULL_OFF;

    // 1 · 🌐 with no browser yet: full on, «open browser» asked, the empty browser already owns the whole box.
    full = browserFullStep(full, { kind: 'rail', docked: browserDocked(cells) });
    const ask = railBrowserRequest(cells);
    const empty = cellLayout(policy, browserFullState(cells), W, H, { sidebar: false, windowWidth: W });
    check('rail → full · open asked · browser owns the box', { on: full.on, line: ask.line, slots: empty.slots.map((s) => [s.id, s.role, s.x, s.y, s.w, s.h]) },
      { on: true, line: 'open browser', slots: [[BROWSER_CELL_ID, 'focus', 0, 0, W, H]] });

    // 2 · main's first answer may still say «closed»: stay full.
    full = browserFullStep(full, { kind: 'native', browserOpen: false, poppedOut: false });
    check('first «closed» answer keeps the full view', full, { on: true, sawOpen: false });

    // 3 · the browser opens: it becomes the person's cell but the focus stays on t2.
    const opened = keepCellsWhileFull(cells, reconcileNativeCells(cells, native(true), policy, CHAT));
    full = browserFullStep(full, { kind: 'native', browserOpen: true, poppedOut: false });
    const fullLayout = cellLayout(policy, browserFullState(opened), W, H, { sidebar: false, windowWidth: W });
    check('browser open while full: one slot, focus kept underneath', { sawOpen: full.sawOpen, slots: fullLayout.slots.map((s) => s.id), focus: opened.focus, browserIsCell: opened.cells.some((c) => c.id === BROWSER_CELL_ID) },
      { sawOpen: true, slots: [BROWSER_CELL_ID], focus: beforeFocus, browserIsCell: true });

    // 4 · Back (the mode action): the layout is the one from before — every slot (place and size) and the strip order of
    // the person's cells; the browser only joins the strip (at its head).
    full = browserFullStep(full, { kind: 'mode' });
    const after = cellLayout(policy, opened, W, H, { sidebar: false, windowWidth: W });
    const slots = (l: typeof before) => l.slots.map((s) => [s.id, s.role, s.x, s.y, s.w, s.h]);
    const strip = (l: typeof before) => (l.strip?.items ?? []).map((i) => i.id).filter((id) => id !== BROWSER_CELL_ID);
    check('Back → every slot and the strip order as before', { on: full.on, slots: slots(after), strip: strip(after), view: opened.view, sizes: opened.sizes },
      { on: false, slots: slots(before), strip: strip(before), view: cells.view, sizes: cells.sizes });
    check('Back → no cell lost, the browser kept as a cell', { lost: before.slots.map((s) => s.id).filter((id) => !opened.cells.some((c) => c.id === id)), browser: opened.cells.filter((c) => c.kind === 'browser').length },
      { lost: [], browser: 1 });

    // 5 · a second 🌐 with the browser docked: full again, nothing new to open (same view · tabs kept) — and it counts as
    // shown at once: with no new «open» report, closing or popping out still ends it.
    full = browserFullStep(full, { kind: 'rail', docked: browserDocked(opened) });
    check('second 🌐 → full (shown), no new browser', { full, line: railBrowserRequest(opened).line }, { full: { on: true, sawOpen: true }, line: null });
    check('re-entered: close with no new open report ends the full view', browserFullStep(full, { kind: 'native', browserOpen: false, poppedOut: false }), BROWSER_FULL_OFF);
    check('re-entered: pop-out with no new open report ends the full view', browserFullStep(full, { kind: 'native', browserOpen: true, poppedOut: true }), BROWSER_FULL_OFF);

    // 6 · Terra #44174 r5 · r6 — Back, then main's two «closed» reports before its late «open» answer: the request (an id
    // unique across pages · «elanous-cells request <id>» → `answered`) lasts until THAT answer, so it never takes the
    // terminal focus; an old page's answer or a browser the person opened (another id) does not end it; main reports an
    // answer once. An older main (no ids) keeps no focus for the request (edge · Terra #44174 r7).
    let req: FullRequest | null = { ids: [fullRequestId('pageB', 1)] };
    const trail: Array<[boolean, boolean]> = [];
    for (const report of [{ docked: false, answered: '' }, { docked: false, answered: 'pageA-1' }, { docked: true, answered: 'pageB-1' }]) {
      const step = fullRequestStep(req, report);
      trail.push([step.keep, step.next !== null]);
      req = step.next;
    }
    check('by id: «closed» · an old page\'s answer · then this answer — kept (no focus taken) · ends with its answer',
      { trail, wire: parseCellsLine('elanous-cells request pageB-1') }, { trail: [[true, true], [true, true], [true, false]], wire: { kind: 'request', id: 'pageB-1' } });
    let old: FullRequest | null = { ids: ['pageB-2'] };
    const oldTrail: boolean[] = [];
    for (const report of [{ docked: false }, { docked: false }, { docked: true }]) { const step = fullRequestStep(old, report); oldTrail.push(step.keep); old = step.next; }
    check('older main (edge): no focus kept for the request — the open follows the normal rule', { oldTrail, done: old === null }, { oldTrail: [false, false, false], done: true });

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
