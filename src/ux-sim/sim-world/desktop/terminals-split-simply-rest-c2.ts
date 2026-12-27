// The desktop host measures a fake device; its real controls, resize listener and layout place the cells.
import { renderPwa } from './overview-render.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY-REST-C2',
  title: 'Desktop grid fills its centre through resize, list and close',
  async run(ctx) {
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions',
    }, { sessionId: 'layout-scene', url: 'http://device/app/chat/', acpSend: () => ({}) });
    try {
      const click = async (selector: string) => {
        const button = page.doc.querySelector<HTMLButtonElement>(selector);
        if (!button) throw new Error(`Missing control: ${selector}`);
        await page.act(() => button.click());
      };
      const terminal = [...page.doc.querySelectorAll('button')].find((b) => b.textContent === 'Terminal');
      if (!terminal) throw new Error('Missing Terminal button');
      await page.act(() => terminal.click());
      for (let i = 0; i < 4; i++) {
        const split = [...page.doc.querySelectorAll('button')].find((b) => b.textContent === 'Split');
        if (!split) throw new Error('Missing Split button');
        await page.act(() => split.click());
      }
      const area = page.doc.querySelector<HTMLElement>('[data-cells]');
      if (!area) throw new Error('Missing cell area');
      let width = 1201;
      Object.defineProperty(area, 'clientWidth', { configurable: true, get: () => width });
      Object.defineProperty(area, 'clientHeight', { configurable: true, get: () => 801 });
      Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440, writable: true });
      const resize = async () => page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
      await resize();
      await page.act(() => { page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'g', altKey: true, shiftKey: true, bubbles: true })); });
      const rects = () => [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')].map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]).sort((a, b) => parseInt(a[1]!) - parseInt(b[1]!) || parseInt(a[0]!) - parseInt(b[0]!));
      const before = rects();
      const beforeIds = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')].map((node) => node.dataset.cellSession);
      await click('[data-el="desktop.side.left.toggle"]');
      const opened = page.doc.querySelector('[data-el="side.left"]')?.getAttribute('data-side-shown');
      width = 941;
      await resize();
      const list = rects();
      const listIds = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')].map((node) => node.dataset.cellSession);
      const closing = area.querySelector<HTMLElement>('[data-cell-kind="terminal"]');
      const close = closing?.querySelector<HTMLButtonElement>('button[aria-label="Close cell"]');
      if (!close) throw new Error('Missing close button');
      const closedId = closing?.dataset.cellSession;
      await page.act(() => close.click());
      const closed = rects();
      const closedIds = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')].map((node) => node.dataset.cellSession);
      const checks = {
        continuity: beforeIds.length === 4 && beforeIds.every(Boolean) && JSON.stringify(beforeIds) === JSON.stringify(listIds) && JSON.stringify(closedIds) === JSON.stringify(beforeIds.filter((id) => id !== closedId)),
        resized: JSON.stringify(before) === JSON.stringify([['0px','0px','601px','401px'],['601px','0px','600px','401px'],['0px','401px','601px','400px'],['601px','401px','600px','400px']]),
        list: opened === 'true' && JSON.stringify(list) === JSON.stringify([['0px','0px','471px','401px'],['471px','0px','470px','401px'],['0px','401px','471px','400px'],['471px','401px','470px','400px']]),
        closed: JSON.stringify(closed) === JSON.stringify([['0px','0px','471px','401px'],['471px','0px','470px','401px'],['0px','401px','941px','400px']]),
      };
      ctx.recorder.event('desktop.terminals.grid', { before, opened, list, closed, checks });
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length ? simWorldFailure(`desktop geometry failed: ${failed.join(', ')} ${JSON.stringify({before,opened,list,closed})}`) : { ok: true };
    } finally { await page.close(); }
  },
}];
