// Real BrowserPane menu handler with fake Electron; no live renderer or native menu claim.
import type { SimWorldScenario } from '../types.js';
import { rig } from './fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-ASK-ABOUT-SELECTION',
  title: 'Ask about selected page text and reject stale menu actions',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const r = rig(ctx.universeRoot);
    const scripts: string[] = [];
    (r.pane as any).window.webContents.executeJavaScript = async (code: string) => { scripts.push(code); return true; };
    r.pane.openForPerson('https://example.test/article');
    const page = (r.pane as any).livePersonTabs()[0].view.webContents;
    scripts.length = 0; // Ignore unrelated initialization scripts.
    const open = (params: object) => {
      page.emit('context-menu', {}, params);
      const menu = r.menus.at(-1);
      return menu?.find(item => item.label === 'Ask Elanous about This');
    };
    const selected = open({ selectionText: 'Chosen text', linkURL: 'https://example.test/link' });
    check('ask item exists', !!selected?.click);
    selected?.click?.();
    check('selection reaches composer script, preferred over link', scripts.length === 1 && scripts[0]!.includes('Chosen text') && !scripts[0]!.includes('https://example.test/link'));
    const fallback = open({ selectionText: '', linkURL: 'https://example.test/link' });
    fallback?.click?.();
    check('empty selection falls back to link', scripts.length === 2 && scripts[1]!.includes('https://example.test/link'));
    const stale = open({ selectionText: 'stale selection' });
    await page.loadURL('https://example.test/other');
    stale?.click?.();
    check('stale menu after navigation cannot write', scripts.length === 2);
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
