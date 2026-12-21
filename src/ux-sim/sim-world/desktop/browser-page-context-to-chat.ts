// BROWSER-PAGE-CONTEXT-TO-CHAT — real BrowserPane «Send Page to Chat» with fake Electron/CDP; no live renderer claim.
// C1 the person's page (title · origin · selection · outline · landmarks) reaches the chat as ONE chip the PWA accepts ·
// E1 a selection touching a password field sends nothing · E2 secrets in the selection and the URL never reach the chip ·
// E3 an agent's tab is refused (its receipts are the door) · E4 a navigation during the read cancels · E5 no chat / chat
// rejects / window gone → a note, never a text append · E6 bounded · E7 malformed page answer → nothing sent.
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig } from './fake-desktop-browser.js';
import { PAGE_CONTEXT_EXPRESSION } from '../../../../apps/desktop/src/browser-page-context.js';
import { browserSelectionNote } from '../../../../apps/pwa/src/lib/browser-selection-chip.js';

type Detail = { text: string; url: string; kind: string };
const detailOf = (script: string): Detail | null => {
  const m = /detail: (\{.*\}) \}\)\)\)\(\)$/.exec(script);
  return m ? JSON.parse(m[1]!) as Detail : null;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PAGE-CONTEXT-TO-CHAT-DESKTOP',
  title: 'The person sends the shown page to the chat as one masked, bounded chip; agent tabs, passwords and stale pages send nothing',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const r = rig(ctx.universeRoot);
    const pane = r.pane as any;
    const scripts: string[] = [];
    let chat: () => Promise<unknown> = async () => true;
    pane.window.webContents.executeJavaScript = async (code: string) => { scripts.push(code); return chat(); };
    r.pane.openForPerson('https://example.test/report');
    const page = pane.livePersonTabs()[0].view.webContents;
    // What the page answers: the context read, then the password guard for the same selection.
    let snapshot: unknown = {
      title: 'Quarterly Report',
      selection: 'growth was 12%',
      headings: [{ level: 1, text: 'Quarterly Report' }, { level: 2, text: 'Revenue' }, { level: 3, text: 'By region' }],
      landmarks: ['banner', 'navigation', 'main', 'navigation'],
    };
    let unsafe = false;
    // After a navigation the new page holds a different selection: the guard's «same text?» comparison fails.
    let selectionGone = false;
    let beforeAnswer: () => Promise<void> = async () => undefined;
    page.debugger.sendCommand = async (method: string, params?: { expression?: string }) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      if (method === 'Runtime.evaluate') {
        if (params?.expression === PAGE_CONTEXT_EXPRESSION) { await beforeAnswer(); return { result: { value: snapshot } }; }
        const selection = selectionGone ? '\u0000gone' : (snapshot as { selection?: string } | null)?.selection ?? '';
        if (params?.expression?.includes('matched: text ===')) return { result: { value: { unsafe, matched: params.expression.includes(`matched: text === ${JSON.stringify(selection)}`) } } };
        return { result: { value: unsafe } };
      }
      return {};
    };

    // C1 · the menu row, then one chip with the whole page context, accepted by the chat's own chip rule.
    pane.onToolbar({ cmd: 'menu' });
    const row = r.menus.at(-1)?.find((i) => i.label === 'Send Page to Chat');
    check('menu offers Send Page to Chat on the person\'s web page', row?.enabled === true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    check('opening the page and menu sends nothing before the click', !scripts.some((code) => detailOf(code)?.kind === 'page'));
    scripts.length = 0;
    row?.click?.();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const sent = scripts.length === 1 ? detailOf(scripts[0]!) : null;
    check('one chip: title · origin · selection · outline · landmarks', sent?.kind === 'page' && sent.url === 'https://example.test' && sent.text ===
      'Page: Quarterly Report\nOrigin: https://example.test\nSelection: growth was 12%\nOutline:\nh1 Quarterly Report\n  h2 Revenue\n    h3 By region\nLandmarks: banner, navigation×2, main');
    const note = browserSelectionNote(sent);
    check('the chat accepts it as one attachment chip', note !== null && note.text.startsWith('example.test\nPage: Quarterly Report'));

    // E1 · the selection touches a password field → nothing sent, a note says why.
    unsafe = true;
    const n1 = scripts.length;
    const e1 = await r.pane.sendPageToChat();
    unsafe = false;
    check('password selection sends nothing', e1 === 'password' && scripts.length === n1 && lastToolbarState(r, 'note') === 'Password fields are not shared with the chat');

    // E2 · secrets in the selection are masked; URL credentials, path, query and fragment never leave.
    await page.loadURL('https://user:pass@example.test/private-path?session=opaqueSecret#fragmentSecret');
    snapshot = { title: 'Settings', selection: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 and password=hunter2', headings: [], landmarks: [] };
    const n2 = scripts.length;
    const e2 = await r.pane.sendPageToChat();
    const masked = scripts.slice(n2).join('');
    check('secrets in selection and URL never reach the chip', e2 === 'sent' && scripts.length === n2 + 1 && masked.includes('Origin: https://example.test')
      && !/ghp_abcdefghij|hunter2|user:pass|private-path|opaqueSecret|fragmentSecret/.test(masked));

    // E2b · a token straddling a display cut (title 120 · heading 80 · selection 300) is masked BEFORE the cut: no prefix of
    // it (shorter than the masker's minimum once cut) reaches the chip. Each token starts a few characters before its cut.
    await page.loadURL('https://example.test/boundary');
    const token = (tail: string) => `ghp_${tail}abcdefghijklmnopqrstuvwxyz0123456789`;
    snapshot = {
      title: `${'t'.repeat(112)} ${token('T')}`,
      selection: `${'s'.repeat(292)} ${token('S')}`,
      headings: [{ level: 2, text: `${'h'.repeat(72)} ${token('H')}` }],
      landmarks: [],
    };
    const nb = scripts.length;
    const eb = await r.pane.sendPageToChat();
    const boundary = scripts.slice(nb).join('');
    check('a token cut by the title, heading or selection bound never leaks a prefix', eb === 'sent' && scripts.length === nb + 1
      && !/ghp_[TSH]/.test(boundary) && boundary.includes('Page: ttt') && boundary.includes('h2 hhh'));

    // E6 · a huge selection is bounded (selection line, then the chip).
    await page.loadURL('https://example.test/long');
    snapshot = { title: 'Long', selection: 'word '.repeat(5000), headings: [], landmarks: [] };
    const n6 = scripts.length;
    await r.pane.sendPageToChat();
    const long = detailOf(scripts[n6] ?? '');
    check('long selection is bounded', scripts.length === n6 + 1 && !!long && long.text.split('\n')[2]!.length === 'Selection: '.length + 300 + 1 && long.text.length <= 1001);

    // A full outline exceeds the chip cap even after the individual line cuts.
    snapshot = { title: 'Long', selection: 'a'.repeat(300),
      headings: Array.from({ length: 12 }, () => ({ level: 1, text: 'b'.repeat(80) })), landmarks: [] };
    const fullIndex = scripts.length;
    await r.pane.sendPageToChat();
    const full = detailOf(scripts[fullIndex] ?? '');
    check('whole chip stops at 1000 characters plus ellipsis', scripts.length === fullIndex + 1
      && full?.text.length === 1001 && full.text.endsWith('…'));

    // E4 · the page navigates while it is being read → nothing sent.
    snapshot = { title: 'Moving', selection: '', headings: [], landmarks: [] };
    beforeAnswer = async () => { page.emit('did-start-navigation', {}, page.getURL(), false, true); };
    const n4 = scripts.length;
    const e4 = await r.pane.sendPageToChat();
    beforeAnswer = async () => undefined;
    check('navigation during the read cancels the send', e4 === 'stale' && scripts.length === n4);

    // E4b · same, with a selection: the new page's selection no longer matches, which must read as «stale», never as a
    // false «Password fields…» note.
    snapshot = { title: 'Moving', selection: 'chosen words', headings: [], landmarks: [] };
    r.pane['pushState']({ note: '' });
    beforeAnswer = async () => { page.emit('did-start-navigation', {}, page.getURL(), false, true); selectionGone = true; };
    const n4b = scripts.length;
    const e4b = await r.pane.sendPageToChat();
    beforeAnswer = async () => undefined;
    selectionGone = false;
    check('navigation with a selection is stale, not a password alarm', e4b === 'stale' && scripts.length === n4b
      && lastToolbarState(r, 'note') !== 'Password fields are not shared with the chat');

    // E7 · a malformed page answer → nothing sent.
    snapshot = { title: 'Bad', selection: '', headings: [{ level: 9, text: 'x' }], landmarks: [] };
    const n7 = scripts.length;
    const e7 = await r.pane.sendPageToChat();
    check('malformed page answer sends nothing', e7 === 'unreadable' && scripts.length === n7 && lastToolbarState(r, 'note') === 'Could not read this page');

    // E5 · no chat takes it · the chat throws · the window is gone → one attempt or none, a note, never a textarea append.
    snapshot = { title: 'Plain', selection: '', headings: [], landmarks: [] };
    chat = async () => false;
    const n5 = scripts.length;
    const noChat = await r.pane.sendPageToChat();
    chat = async () => { throw new Error('renderer gone'); };
    const rejected = await r.pane.sendPageToChat();
    check('no chat or a failing chat: a note, no text append', noChat === 'no-chat' && rejected === 'no-chat' && scripts.length === n5 + 2
      && !scripts.slice(n5).some((s) => s.includes('textarea')) && lastToolbarState(r, 'note') === 'Open a chat to attach this');
    chat = async () => true;
    const destroyed = pane.window.isDestroyed;
    pane.window.isDestroyed = () => true;
    const n5b = scripts.length;
    const gone = await r.pane.sendPageToChat();
    pane.window.isDestroyed = destroyed;
    check('window gone: nothing sent', gone === 'no-chat' && scripts.length === n5b);

    // E3 · the agent's tab is shown → refused; the menu row is disabled there.
    r.pane.show(false);
    await r.pane.agentAction('open', { url: 'https://shop.example/' });
    const n3 = scripts.length;
    const e3 = await r.pane.sendPageToChat();
    check('agent tab is refused', pane.shown !== 'human' && e3 === 'agent-tab' && scripts.length === n3 && lastToolbarState(r, 'note') === 'Agent pages reach the chat through their receipts');

    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
