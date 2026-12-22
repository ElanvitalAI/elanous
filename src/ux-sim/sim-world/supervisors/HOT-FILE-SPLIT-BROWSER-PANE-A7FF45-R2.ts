// HOT-FILE-SPLIT-BROWSER-PANE-A7FF45-R2 — browser-pane.ts was split into tabs · session · page · chrome-commands · pick modules.
// Done-when: the REAL BrowserPane (fake Electron devices) still answers the toolbar through every moved module — tab strip,
// find, zoom, ⋯ menu, downloads (session wiring), «Ask about this» (page) — and a malformed toolbar command, a password page,
// no open chat and a navigated-away tab each change nothing they should not. No shadow mode.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { type FakeWebContents, lastToolbarState, rig, toolbarOf } from '../desktop/fake-desktop-browser.js';

type TabRow = { url: string; active: boolean; pinned: boolean };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-BROWSER-PANE-A7FF45-R2',
  title: 'Split browser pane keeps the tab strip, find, zoom, menu and downloads working through its new modules',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-pane.split.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(home, { recursive: true });
    const r = rig(home);
    const toolbar = (target: string) => toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, target);
    const tabs = () => (lastToolbarState(r, 'tabs') as TabRow[] | undefined) ?? [];

    // C1 · tabs module, reached from the toolbar (chrome-commands module).
    r.pane.openForPerson('https://one.example/');
    r.pane.newPersonTab('https://two.example/', true);
    check('a second tab opens and is the active one', tabs().map((t) => [t.url, t.active]), [['https://one.example/', false], ['https://two.example/', true]]);
    toolbar('elanous-browser://tabpin?u=1');
    check('pin from the toolbar', tabs().map((t) => t.pinned), [true, false]);
    toolbar('elanous-browser://tab?u=1');
    check('select from the toolbar', tabs().map((t) => t.active), [false, true]);
    toolbar('elanous-browser://tabclose?u=1');
    check('close from the toolbar leaves one tab', tabs().map((t) => t.url), ['https://two.example/']);

    // E1 · a malformed toolbar command is refused by the parser and changes nothing.
    toolbar('elanous-browser://tabclose?u=-1');
    check('malformed close changes nothing', tabs().map((t) => t.url), ['https://two.example/']);

    // C1 · find and zoom (chrome-commands module).
    r.pane.openFind();
    check('find opens the find bar', lastToolbarState(r, 'finding'), true);
    toolbar('elanous-browser://findclose');
    check('find closes from the toolbar', lastToolbarState(r, 'finding'), false);
    r.pane.zoomShown('in');
    check('zoom in reports the new percent', String(lastToolbarState(r, 'note')).startsWith('Zoom ') && lastToolbarState(r, 'note') !== 'Zoom 100%', true);
    check('the ⋯ menu still builds', r.pane.menuTemplate().length > 0, true);

    // C1 · session module wired the download handler on the browser partition.
    const source = r.views.find((v) => v.webContents.loads.includes('https://two.example/'))!.webContents;
    const saved = r.session.download('report.pdf', (path) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, 'x'); }, source);
    const again = r.session.download('report.pdf', (path) => writeFileSync(path, 'y'), source);
    check('downloads land with unique names', [basename(saved), basename(again)], ['report.pdf', 'report (1).pdf']);

    // C2 · «Ask about this» (page module · BROWSER-ASK-SUBJECT-MOVE): a safe page puts one chip in the chat, carrying only
    // the page's origin. The fake renderer answers the password screen; the main window records what it was asked to run.
    type AskPane = {
      personTabs: Array<{ view: { webContents: FakeWebContents } }>;
      window: { webContents: { executeJavaScript(code: string): Promise<unknown> } };
      askAboutSubject(tab: unknown, subject: { text: string; kind: string }, stillOnPage: () => boolean, selection?: string): Promise<void>;
    };
    const ask = r.pane as unknown as AskPane;
    const page = ask.personTabs[ask.personTabs.length - 1]!;
    const wc = page.view.webContents;
    await wc.loadURL('https://two.example/inbox?token=s3cr3t#frag');
    let pageHasPassword = false;
    // The fake's own answers are typed narrowly; this patch answers the password screen, so widen the slot it replaces.
    const cdp = wc.debugger as { sendCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown> };
    const realSend = cdp.sendCommand;
    cdp.sendCommand = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      if (method === 'Runtime.evaluate' && params?.contextId === 7) return { result: { value: pageHasPassword } };
      return realSend(method, params);
    };
    const chatScripts: string[] = [];
    let chatTakesChip = true;
    ask.window.webContents.executeJavaScript = async (code: string) => { chatScripts.push(code); return chatTakesChip; };
    const noteBefore = lastToolbarState(r, 'note');
    await ask.askAboutSubject(page, { text: 'Quarterly numbers', kind: 'page' }, () => true);
    check('a safe page sends exactly one chat chip', chatScripts.length, 1);
    check('the chip names the subject', chatScripts[0]?.includes('"text":"Quarterly numbers"'), true);
    check('the chip carries only the origin', chatScripts[0]?.includes('"url":"https://two.example"'), true);
    check('no path, query or fragment reaches the chat', /inbox|s3cr3t|frag/.test(chatScripts[0] ?? ''), false);
    check('a landed chip leaves the toolbar note alone', lastToolbarState(r, 'note'), noteBefore);

    // E2 · a page with a password field in the selection is refused before anything reaches the chat.
    pageHasPassword = true;
    await ask.askAboutSubject(page, { text: 'hunter2', kind: 'page' }, () => true);
    check('password page sends nothing to the chat', chatScripts.length, 1);
    check('password page explains the refusal', lastToolbarState(r, 'note'), 'Password fields are not shared with the chat');

    // E3 · no chat takes the chip: the person is told to open one; a tab that left the page sends nothing.
    pageHasPassword = false;
    chatTakesChip = false;
    await ask.askAboutSubject(page, { text: 'Quarterly numbers', kind: 'page' }, () => true);
    check('no chat open → one attempt, then the note', [chatScripts.length, lastToolbarState(r, 'note')], [2, 'Open a chat to attach this']);
    await ask.askAboutSubject(page, { text: 'Quarterly numbers', kind: 'page' }, () => false);
    check('a tab that navigated away sends nothing', chatScripts.length, 2);

    ctx.recorder.event('browser-pane.split.result', { failures });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
