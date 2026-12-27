import { readFileSync } from 'node:fs';
import { renderPwa } from './overview-render.js';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';
import {
  cellLayout,
  canSplitTerminalPane,
  defaultCellState,
  parseDesktopCellLayout,
  readCellState,
  terminalSplitRects,
  splitTerminalTree,
  removeTerminalTree,
  terminalsBeside,
  terminalSplitLeaves,
  writeCellState,
  type CellKind,
  type CellState,
  type TerminalSplitNode,
} from '../../../../src/maturity/desktop-cell-layout.js';
import { paneKeyAction } from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';

const directionOf = (action: ReturnType<typeof paneKeyAction>): string | null => (action && 'direction' in action ? action.direction : null);

const ROOT = join(import.meta.dir, '../../../..');
const policy = parseDesktopCellLayout(parse(readFileSync(join(ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));

const mint = (prefix: string) => {
  let n = 0;
  return (_kind: CellKind) => `${prefix}${++n}`;
};

const areaIsExact = (rects: readonly { x: number; y: number; w: number; h: number }[], width: number, height: number): boolean => {
  if (rects.length === 0 || rects.some((r) => r.x < 0 || r.y < 0 || r.w <= 0 || r.h <= 0 || r.x + r.w > width || r.y + r.h > height)) return false;
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i]!;
    for (let j = i + 1; j < rects.length; j++) {
      const b = rects[j]!;
      if (Math.max(a.x, b.x) < Math.min(a.x + a.w, b.x + b.w) && Math.max(a.y, b.y) < Math.min(a.y + a.h, b.y + b.h)) return false;
    }
  }
  return rects.reduce((sum, r) => sum + r.w * r.h, 0) === width * height;
};

const stateFor = (root: TerminalSplitNode, ids: readonly string[]): CellState => {
  const cells = ids.map((id) => ({ id, kind: 'terminal' as const, terminalId: `terminal-${id}`, launcher: 'shell' }));
  return { ...defaultCellState(policy, mint('default-')), cells, focus: ids.at(-1) ?? null, companion: null, stripTop: [], view: 'focus', sizes: { focusRatio: null, driverRatio: null }, driving: null, terminalSplit: { root, focus: ids.at(-1) ?? ids[0] ?? null } };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY',
  title: 'Terminal mode uses a real split tree, fills the area, remembers it, and leaves Ctrl+D for the shell',
  async run(ctx) {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5'];
    let root: TerminalSplitNode = { kind: 'pane', id: ids[0]! };
    root = splitTerminalTree(root, 'p1', 'right', 'p2');
    root = splitTerminalTree(root, 'p2', 'down', 'p3');
    root = splitTerminalTree(root, 'p3', 'right', 'p4');
    root = splitTerminalTree(root, 'p1', 'down', 'p5');
    const state = stateFor(root, ids);
    const checks: Array<[string, boolean]> = [];
    for (const [width, height] of [[1200, 800], [941, 601]] as const) {
      const direct = terminalSplitRects(root, width, height);
      const placed = cellLayout(policy, state, width, height, { sidebar: false }).slots.filter((slot) => ids.includes(slot.id));
      checks.push([`tree covers ${width}x${height}`, areaIsExact(direct, width, height)]);
      checks.push([`cellLayout covers ${width}x${height}`, areaIsExact(placed, width, height)]);
    }
    const restored = readCellState(writeCellState(state), policy, mint('restored-'));
    checks.push(['state round trip keeps the split tree', JSON.stringify(restored.terminalSplit) === JSON.stringify(state.terminalSplit)]);
    const closed = removeTerminalTree(root, 'p3');
    checks.push(['closing a pane leaves a covering neighbour tree', !!closed && areaIsExact(terminalSplitRects(closed, 941, 601), 941, 601) && !terminalSplitRects(closed, 941, 601).some((r) => r.id === 'p3')]);
    checks.push(['mac split keys reach the right and down actions', directionOf(paneKeyAction({ key: 'd', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, true)) === 'right' && directionOf(paneKeyAction({ key: 'd', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }, true)) === 'down']);
    checks.push(['Ctrl keyboard split keys use Ctrl+Alt', directionOf(paneKeyAction({ key: 'd', metaKey: false, ctrlKey: true, altKey: true, shiftKey: false }, false)) === 'right' && directionOf(paneKeyAction({ key: 'd', metaKey: false, ctrlKey: true, altKey: true, shiftKey: true }, false)) === 'down']);
    checks.push(['plain Ctrl+D reaches the shell', paneKeyAction({ key: 'd', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, false) === null]);
    checks.push(['narrow pane refuses another split', !canSplitTerminalPane(root, 'p4', 'right', 300, 200, policy.terminalSplit)]);
    checks.push(['older Windows aliases remain', paneKeyAction({ key: 't', metaKey: false, ctrlKey: false, altKey: true, shiftKey: true }, false)?.kind === 'new' && paneKeyAction({ key: 'ArrowLeft', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false }, false)?.kind === 'focus']);
    const extra = { id: 'other', kind: 'terminal' as const, terminalId: 'terminal-other', launcher: 'shell' };
    const beside = { ...state, cells: [...state.cells, extra] };
    const slotsOf = (focus: string) => cellLayout(policy, { ...beside, focus }, 1200, 800, { sidebar: false }).slots;
    const large = slotsOf('other').find((slot) => slot.role === 'focus');
    checks.push(['a terminal outside the split opens large, and a split pane brings the split back', large?.id === 'other' && slotsOf('p2').length === ids.length && slotsOf('p2').every((slot) => ids.includes(slot.id))]);
    // Terminals opened with «+» (no split asked): they stand beside each other at full height, no flat preview with an empty space under it.
    const plain = (count: number, extraCells: CellState['cells'] = []): CellState => ({ ...stateFor({ kind: 'pane', id: 'p1' }, ids.slice(0, count)), terminalSplit: undefined, cells: [...ids.slice(0, count).map((id) => ({ id, kind: 'terminal' as const, terminalId: `terminal-${id}`, launcher: 'shell' })), ...extraCells] });
    const drawn = (state: CellState, width: number, height: number) => cellLayout(policy, state, width, height, { sidebar: false });
    const two = drawn(terminalsBeside(plain(2), policy, 1200, 800), 1200, 800);
    checks.push(['before: the second of two plain terminals was a small preview', drawn(plain(2), 1200, 800).strip?.items[0]?.mode === 'mini']);
    checks.push(['two plain terminals fill the area at full height', two.strip === null && two.slots.length === 2 && areaIsExact(two.slots, 1200, 800) && two.slots.every((slot) => slot.h === 800)]);
    const five = terminalsBeside(plain(5), policy, 2560, 1400);
    checks.push(['five plain terminals fill a wide window', drawn(five, 2560, 1400).slots.length === 5 && areaIsExact(drawn(five, 2560, 1400).slots, 2560, 1400)]);
    checks.push(['nothing to do the second time', terminalsBeside(five, policy, 2560, 1400) === five]);
    checks.push(['a window without room keeps the small preview', terminalsBeside(plain(2), policy, 300, 200).terminalSplit === undefined]);
    const placesFor = (focus: string) => JSON.stringify(drawn({ ...five, focus }, 1270, 700).slots.map((slot) => [slot.id, slot.x, slot.y, slot.w, slot.h]));
    checks.push(['a click on any terminal moves none of them', ids.every((id) => placesFor(id) === placesFor('p1'))]);
    const dragged = { ...plain(3), terminalSplit: { root: { kind: 'split' as const, direction: 'right' as const, ratio: 0.7, a: { kind: 'pane' as const, id: 'p2' }, b: { kind: 'pane' as const, id: 'p1' } }, focus: 'p1' } };
    const third = terminalsBeside(dragged, policy, 1600, 900).terminalSplit?.root;
    checks.push(['panes that stand keep their share when one more opens', third?.kind === 'split' && third.ratio === 0.7 && terminalSplitLeaves(third).length === 3]);
    const gone = terminalsBeside({ ...dragged, cells: dragged.cells.filter((cell) => cell.id !== 'p2') }, policy, 1600, 900);
    checks.push(['a pane whose terminal is gone leaves no hole', areaIsExact(drawn(gone, 1600, 900).slots, 1600, 900) && terminalSplitLeaves(gone.terminalSplit!.root).join() === 'p1,p3']);
    for (const [name, ok] of checks) ctx.recorder.event('desktop.terminals-split-simply.check', { name, ok });
    // Exercise the actual desktop entry and controls in an isolated browser. Only
    // the browser events and the external daemon are synthetic.
    for (const how of ['button', 'key'] as const) {
      for (const direction of ['right', 'down'] as const) {
        const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
        const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({ launchers: [shell] }), {
          desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions',
        }, { url: 'http://device/app/chat/', sessionId: `split-${ctx.seed}-${how}-${direction}`, acpSend: () => ({}) });
        try {
          const click = async (text: string) => {
            const button = [...page.doc.querySelectorAll('button')].find((item) => item.textContent === text);
            if (!button) throw new Error(`Missing ${text} button`);
            await page.act(() => button.click());
          };
          await click('Terminal');
          await click('Split right');
          const area = page.doc.querySelector<HTMLElement>('[data-cells]');
          if (!area) throw new Error('Missing terminal area');
          let width = 1201;
          Object.defineProperty(area, 'clientWidth', { configurable: true, get: () => width });
          Object.defineProperty(area, 'clientHeight', { configurable: true, get: () => 801 });
          Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440 });
          const resize = async () => page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
          await resize();
          if (how === 'button') await click(direction === 'right' ? 'Split right' : 'Split down');
          else await page.act(() => {
            page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'd', ctrlKey: true, altKey: true, shiftKey: direction === 'down', bubbles: true }));
          });
          const cells = () => [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
          const rects = () => cells().map((node) => ({ x: parseInt(node.style.left, 10), y: parseInt(node.style.top, 10), w: parseInt(node.style.width, 10), h: parseInt(node.style.height, 10) }));
          const positions = rects();
          const expected = direction === 'right'
            ? [{ x: 0, y: 0, w: 601, h: 801 }, { x: 601, y: 0, w: 600, h: 801 }]
            : [{ x: 0, y: 0, w: 1201, h: 401 }, { x: 0, y: 401, w: 1201, h: 400 }];
          checks.push([`${how} ${direction} shipped split`, JSON.stringify(positions) === JSON.stringify(expected)]);
          width = 941;
          await resize();
          checks.push([`${how} ${direction} resize covers area`, cells().length === 2 && areaIsExact(rects(), 941, 801)]);
          const toggle = page.doc.querySelector<HTMLButtonElement>('[data-el="desktop.side.left.toggle"]');
          if (!toggle) throw new Error('Missing terminal list toggle');
          await page.act(() => toggle.click());
          checks.push([`${how} ${direction} list covers area`, page.doc.querySelector('[data-el="side.left"]')?.getAttribute('data-side-shown') === 'true' && cells().length === 2 && areaIsExact(rects(), 941, 801)]);
          width = 200;
          await resize();
          const countBefore = cells().length;
          await click('Split right');
          checks.push([`${how} ${direction} narrow refusal`, countBefore === 2 && cells().length === countBefore && (page.doc.body.textContent?.includes('There is not enough room for another pane') ?? false)]);
          width = 941;
          await resize();
          const close = cells()[0]?.querySelector<HTMLButtonElement>('button[aria-label="Close cell"]');
          if (!close) throw new Error('Missing close cell button');
          await page.act(() => close.click());
          checks.push([`${how} ${direction} close covers area`, cells().length === 1 && areaIsExact(rects(), 941, 801)]);
        } finally { await page.close(); }
      }
    }
    const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length === 0 ? { ok: true } : { ok: false, diff: failed.join('; '), reason: failed.join('; ') };
  },
}];
