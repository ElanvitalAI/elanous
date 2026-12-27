// First-start core claim against the real desktop CellShell, not a model of the view.
// Further scene steps must exercise the switches, persistence, command box and approvals.
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from './overview-render.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIMPLE-VIEW-IS-THE-DEFAULT',
  title: 'The desktop starts in Simple view',
  async run(ctx) {
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true, children: 'Conversation content', navigation: () => 'Conversation list',
    }, { sessionId: 'simple-view-scene', url: 'http://device/app/chat/' });
    try {
      const list = page.doc.querySelector('[data-el="side.left"]');
      const observed = {
        work: page.doc.body.textContent?.includes('Conversation content') ?? false,
        listOpen: list?.getAttribute('data-side-shown') === 'true',
        more: !!page.doc.querySelector('[data-el="desktop.view.more"]'),
        moreEntries: ['Browser', 'Files', 'Studios', 'Usage', 'Account', 'Settings'].filter((label) => page.doc.querySelector('[data-el="desktop.view.more"]')?.textContent?.includes(label)),
      };
      const expected = { work: true, listOpen: false, more: true, moreEntries: ['Browser', 'Files', 'Studios', 'Usage', 'Account', 'Settings'] };
      ctx.recorder.event('desktop.check', { name: 'first start', actual: observed, expected });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) return { ok: false, reason: 'simple-view-first-start', diff: JSON.stringify({ observed, expected }) };
      const full = [...page.doc.querySelectorAll('button')].find(button => button.textContent === 'Full');
      await page.act(() => { full?.click(); });
      const afterFull = { saved: page.window.localStorage.getItem('elanous.desktop.view.v1'), work: page.doc.body.textContent?.includes('Conversation content'), more: !!page.doc.querySelector('[data-el="desktop.view.more"]') };
      const wantFull = { saved: 'full', work: true, more: false };
      ctx.recorder.event('desktop.check', { name: 'switch to full without losing work', actual: afterFull, expected: wantFull });
      if (JSON.stringify(afterFull) !== JSON.stringify(wantFull)) return { ok: false, reason: 'simple-view-switch-full', diff: JSON.stringify({ afterFull, wantFull }) };
      await page.act(() => { page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, altKey: true, bubbles: true, cancelable: true })); });
      const afterKey = { saved: page.window.localStorage.getItem('elanous.desktop.view.v1'), work: page.doc.body.textContent?.includes('Conversation content'), more: !!page.doc.querySelector('[data-el="desktop.view.more"]') };
      const wantKey = { saved: 'simple', work: true, more: true };
      ctx.recorder.event('desktop.check', { name: 'shortcut returns to simple', actual: afterKey, expected: wantKey });
      if (JSON.stringify(afterKey) !== JSON.stringify(wantKey)) return { ok: false, reason: 'simple-view-shortcut', diff: JSON.stringify({ afterKey, wantKey }) };
      const press = async (label: string, inside: string) => page.act(() => {
        [...(page.doc.querySelector(inside)?.querySelectorAll('button') ?? [])].find(button => button.textContent === label)?.click();
      });
      const rightShown = () => { const side = page.doc.querySelector('[data-el="side.right"]'); return !!side && !side.hasAttribute('hidden'); };
      // The app starts in the chat: the browser asked for there opens beside the chat, and the menu that lay over it is gone.
      const more = page.doc.querySelector('[data-el="desktop.view.more"]') as HTMLDetailsElement;
      // The mark of the right side always stands there (CEO 12-27); pressed = folded.
      const rightMark = () => page.doc.querySelector('[data-el="desktop.side.right.toggle"]');
      const chatRight = () => rightMark()?.getAttribute('aria-pressed') === 'false';
      if (!rightMark()) return { ok: false, reason: 'simple-view-right-mark', diff: 'the folded right side has no mark' };
      const asked: string[] = []; const info = console.info;
      console.info = (...line: unknown[]) => { asked.push(String(line[0])); };
      try { await page.act(() => { more.open = true; }); await press('Browser', '[data-el="desktop.view.more"]'); } finally { console.info = info; }
      const chat = { opened: chatRight(), menuOpen: more.open, browserAsked: asked.some((line) => line.startsWith('elanous-cells open browser')), closed: false };
      await page.act(() => { (page.doc.querySelector('[data-el="desktop.side.right.toggle"]') as HTMLElement | null)?.click(); });
      chat.closed = !chatRight();
      const wantChat = { opened: true, menuOpen: false, browserAsked: true, closed: true };
      ctx.recorder.event('desktop.check', { name: 'the browser asked for in the chat opens beside the chat', actual: chat, expected: wantChat });
      if (JSON.stringify(chat) !== JSON.stringify(wantChat)) return { ok: false, reason: 'simple-view-chat-browser', diff: JSON.stringify({ chat, wantChat }) };
      await press('Browser', '[data-el="desktop.view.more"]');
      await press('Terminal', 'body');
      const start = rightShown();
      await press('Browser', '[data-el="desktop.view.more"]');
      const opened = rightShown();
      await page.act(() => { (page.doc.querySelector('[data-el="desktop.side.right.toggle"]') as HTMLElement | null)?.click(); });
      const right = { start, opened, closed: !rightShown() }; const wantRight = { start: false, opened: true, closed: true };
      ctx.recorder.event('desktop.check', { name: 'the browser asked for in Simple view is seen and can be closed', actual: right, expected: wantRight });
      if (JSON.stringify(right) !== JSON.stringify(wantRight)) return { ok: false, reason: 'simple-view-browser-seen', diff: JSON.stringify({ right, wantRight }) };
      return { ok: true };
    } finally {
      await page.close();
    }
  },
}];
