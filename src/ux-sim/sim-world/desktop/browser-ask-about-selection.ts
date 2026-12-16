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
    let chatLands = true; // Whether a chat page takes the chip.
    (r.pane as any).window.webContents.executeJavaScript = async (code: string) => { scripts.push(code); return chatLands; };
    r.pane.openForPerson('https://example.test/article');
    const page = (r.pane as any).livePersonTabs()[0].view.webContents;
    let pagePassword = false; // What the page-side password guard answers (a selection touching a password field).
    let guardAnswer: () => Promise<boolean> = async () => pagePassword;
    let currentSelection = '';
    page.debugger.sendCommand = async (method: string, params?: { expression?: string }) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate') {
        const unsafe = await guardAnswer();
        return { result: { value: params?.expression?.includes('matched: text ===')
          ? { unsafe, matched: params.expression.includes(`matched: text === ${JSON.stringify(currentSelection)}`) }
          : unsafe } };
      }
      return {};
    };
    scripts.length = 0; // Ignore unrelated initialization scripts.
    const open = (params: { selectionText?: string; [key: string]: unknown }) => {
      currentSelection = params.selectionText ?? '';
      page.emit('context-menu', {}, params);
      const menu = r.menus.at(-1);
      return menu?.find(item => item.label === 'Ask Elanous about This');
    };
    const wait = () => new Promise((resolve) => setTimeout(resolve, 5));
    const selected = open({ selectionText: 'Chosen text', linkURL: 'https://example.test/link' });
    check('ask item exists', !!selected?.click);
    selected?.click?.();
    await wait();
    check('selection reaches composer script, preferred over link', scripts.length === 1 && scripts[0]!.includes('elanous:browser-selection') && scripts[0]!.includes('Chosen text') && !scripts[0]!.includes('https://example.test/link'));
    await page.loadURL('https://user:pass@example.test/private-path?session=opaqueSecret#fragmentSecret');
    const urlCheck = scripts.length;
    open({ selectionText: 'safe selected text' })?.click?.();
    await wait();
    const payload = scripts[urlCheck] ?? '';
    check('chip metadata contains only origin, never URL secrets', scripts.length === urlCheck + 1 && payload.includes('https://example.test') && !/user:pass|private-path|opaqueSecret|fragmentSecret/.test(payload));
    await page.loadURL('https://example.test/article');
    scripts.splice(urlCheck); // Keep the remaining scenario's existing delivery counts.
    const fallback = open({ selectionText: '', linkURL: 'https://example.test/link' });
    fallback?.click?.();
    await wait();
    check('empty selection falls back to link', scripts.length === 2 && scripts[1]!.includes('https://example.test/link'));
    const stale = open({ selectionText: 'stale selection' });
    await page.loadURL('https://example.test/other');
    stale?.click?.();
    await wait();
    check('stale menu after navigation cannot write', scripts.length === 2);
    const before = scripts.length;
    open({ selectionText: 'x'.repeat(5000) })?.click?.();
    await wait();
    check('long selection is bounded', scripts.length === before + 1 && scripts[before]!.length < 2000);
    open({ selectionText: 'hunter2', formControlType: 'input-password' })?.click?.();
    await wait();
    pagePassword = true; // Ancestor/other route: the selection spans a password field the menu params do not show.
    open({ selectionText: 'before hunter3 after' })?.click?.();
    await wait();
    open({ linkURL: 'https://example.test/pw' })?.click?.();
    await wait();
    pagePassword = false;    check('password field selection is not sent', scripts.length === before + 1 && !scripts.join('').includes('hunter2') && !scripts.join('').includes('hunter3') && !scripts.join('').includes('/pw'));
    // No chat page takes the chip: exactly one chip attempt, never an appended-text fallback.
    chatLands = false;
    const n0 = scripts.length;
    open({ selectionText: 'orphan text' })?.click?.();
    await wait();
    check('no chat: one chip attempt, no text append', scripts.length === n0 + 1 && scripts[n0]!.includes('elanous:browser-selection') && !scripts.slice(n0).some(c => c.includes('textarea')));
    chatLands = true;
    // A selection made inside a cross-origin frame cannot be screened: refused.
    const n1 = scripts.length;
    open({ selectionText: 'framed', frameURL: 'https://login.other.test/f' })?.click?.();
    await wait();
    check('cross-origin frame selection is refused', scripts.length === n1);
    // Selection changes after the menu snapshot but before its screen executes.
    const raceCount = scripts.length;
    const changed = open({ selectionText: 'original sensitive text' });
    currentSelection = 'different harmless text';
    changed?.click?.();
    await wait();
    check('changed selection cannot send the old snapshot', scripts.length === raceCount);
    // The page navigates while the password guard is still answering: nothing is sent.
    let release: (v: boolean) => void = () => undefined;
    guardAnswer = () => new Promise<boolean>((resolve) => { release = resolve; });
    const n2 = scripts.length;
    const raced = open({ selectionText: 'racing text' });
    raced?.click?.();
    await wait();
    await page.loadURL('https://example.test/moved');
    release(false);
    await wait();
    check('navigation during the guard cancels the chip', scripts.length === n2);
    guardAnswer = async () => false;
    const n3 = scripts.length;
    const reload = open({ selectionText: 'stale after reload' });
    page.emit('did-start-navigation', {}, page.getURL(), false, true);
    reload?.click?.();
    await wait();
    check('same-url reload invalidates the menu', scripts.length === n3);
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
