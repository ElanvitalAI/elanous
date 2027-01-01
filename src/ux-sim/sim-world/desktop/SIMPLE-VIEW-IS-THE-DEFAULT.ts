// First-start core claim against the real desktop CellShell, not a model of the view.
// Further scene steps must exercise the switches, persistence, command box and approvals.
import type { SimWorldScenario } from '../types.js';
import { desktopButton, renderPwa } from './overview-render.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIMPLE-VIEW-IS-THE-DEFAULT',
  title: 'The desktop starts in Simple view',
  async run(ctx) {
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true, children: 'Conversation content', navigation: () => 'Conversation list',
    }, { sessionId: 'simple-view-scene', url: 'http://device/app/chat/' });
    try {
      const list = page.doc.querySelector('[data-el="side.left"]');
      const row = () => page.doc.querySelector('[role="group"][aria-label="Desktop mode"]');
      const look = () => ({
        saved: page.window.localStorage.getItem('elanous.desktop.view.v1'), work: page.doc.body.textContent?.includes('Conversation content') ?? false,
        listOpen: list?.getAttribute('data-side-shown') === 'true', words: (row()?.textContent ?? '').trim(),
        marks: ['desktop.side.left.toggle', 'desktop.view.new', 'desktop.side.right.toggle'].filter((name) => page.doc.querySelector(`[data-el="${name}"]`)).length,
      });
      const same = (name: string, actual: unknown, expected: unknown): string | null => {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        return JSON.stringify(actual) === JSON.stringify(expected) ? null : JSON.stringify({ name, actual, expected });
      };
      const key = () => page.act(() => { page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, altKey: true, bubbles: true, cancelable: true })); });
      // CEO 12-28: Chat and Terminal are in the left rail and splitting in each terminal, so the row says no word: the left mark and «+» only (no right mark while nothing stands beside the chat).
      const { saved: _first, ...first } = look();
      let wrong = same('first start: the work and two marks', first, { work: true, listOpen: false, words: '', marks: 2 });
      if (wrong) return { ok: false, reason: 'simple-view-first-start', diff: wrong };
      await key();
      const full = look();
      wrong = same('the shortcut shows everything without losing work', { saved: full.saved, work: full.work, modes: full.words.startsWith('ChatTerminal') }, { saved: 'full', work: true, modes: true });
      if (wrong) return { ok: false, reason: 'simple-view-switch-full', diff: wrong };
      await key();
      const back = look();
      wrong = same('the shortcut returns to simple', { saved: back.saved, work: back.work, words: back.words }, { saved: 'simple', work: true, words: '' });
      if (wrong) return { ok: false, reason: 'simple-view-shortcut', diff: wrong };
      const mark = () => page.doc.querySelector<HTMLElement>('[data-el="desktop.side.right.toggle"]');
      const open = () => mark()?.getAttribute('aria-pressed') === 'false';
      const press = () => page.act(() => { mark()?.click(); });
      // With a browser beside the chat, the right mark appears and opens/folds it; without one, it stays absent.
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:cells-native', { detail: { browser: { open: false, poppedOut: false, driving: false, title: 'Example', side: true }, files: { open: false } } })); });
      const seen = [open()]; await press(); seen.push(open()); await press(); seen.push(open());
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
      const terminal = page.doc.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-space');
      seen.push(open()); await press(); seen.push(open()); await press(); seen.push(open());
      wrong = same('the right side opens and folds from its mark in both modes', { terminal, seen }, { terminal: 'terminal', seen: [false, true, false, false, true, false] });
      if (wrong) return { ok: false, reason: 'simple-view-right-mark', diff: wrong };
      return { ok: true };
    } finally {
      await page.close();
    }
  },
}];
