import desktopPolicy from '../../graphs/policies/desktop-browser.yaml';
// ELANOUS-BROWSER-EXT-COMPANION — scene: the real hub (Bun.serve on a free loopback port) ⇄ the real extension logic
// (apps/browser-extension/core.js) over a real WebSocket, with a fake chrome.* (tabs · tab groups · debugger), and the agent's
// companion_browser_* tools on top. Pairing → share one tab → tabs/snapshot/click/navigate → unshared tab, denied CDP and
// chrome:// refused → Stop. Plus: the extension's policy.js equals the YAML. Literals (rule 11).
// ELANOUS-BROWSER-EXT-ACCOUNT — scene 2: «sign in here» from a fake vault (the test universe never reads the real one): the side
// panel asks → «Always allow» remembered → the second fill asks nothing; «Don't allow» fills nothing; an unshared tab, an http page
// and a site with no saved sign-in are refused with a sentence; the values appear in no tool result, hub log, file or snapshot.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import shippedPack from '../../graphs/policies/browser-companion.yaml';
import { COMPANION_BROWSER_RUNTIMES, setCompanionToolDeps } from '../tool-runtime/companion-browser-runtimes';
import { CompanionHub } from './hub';
import { parseCompanionPolicy } from './protocol';

// The extension ships plain JavaScript (no build, no .d.ts): load it by path and type only what the scene uses.
interface ExtPolicy { port: number; groupTitle: string; groupColor: string; refusedUrlPrefixes: string[]; cdpDeniedMethods: string[]; cdpDeniedDomains: string[] }
interface ExtCompanion {
  connect(code?: string): Promise<void>;
  share(tabId: number): Promise<{ ok: boolean; error?: string }>;
  stop(): Promise<void>;
  handleRequest(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  status(): { connected: boolean; paired: boolean; browser: string; error: string; consent: null | { tabId: number; host: string; message: string; detail: string; buttons: { once: string; always: string; deny: string } } };
  subscribe(l: (s: ReturnType<ExtCompanion['status']>) => void): () => void;
  answerConsent(answer: string): boolean;
}
const EXT_DIR = join(import.meta.dir, '../../apps/browser-extension');
const { createCompanion } = require(join(EXT_DIR, 'core.js')) as { createCompanion(o: Record<string, unknown>): ExtCompanion };
const { POLICY } = require(join(EXT_DIR, 'policy.js')) as { POLICY: ExtPolicy };

type Tab = { id: number; url: string; title: string; groupId: number; windowId: number; active: boolean; incognito?: boolean };

/** A sign-in form per tab: what the page's username/password fields hold and whether the form was submitted. */
type Form = { username: string; password: string; submitted: boolean };

function fakeChrome(tabs: Tab[], forms: Record<number, Form> = {}) {
  const groups: Array<{ id: number; title: string; windowId: number; color?: string }> = [];
  const store: Record<string, unknown> = {};
  const cdpSent: string[] = [];
  const attachedLog: number[] = [];
  const detachedLog: number[] = [];
  const updatedListeners = new Set<(id: number, info: { status?: string }) => void>();
  const chrome = {
    storage: { local: { get: async (k: string) => ({ [k]: store[k] }), set: async (o: Record<string, unknown>) => { Object.assign(store, o); } } },
    tabGroups: {
      query: async (q: { title?: string; windowId?: number }) => groups.filter((g) => (q.title === undefined || g.title === q.title) && (q.windowId === undefined || g.windowId === q.windowId)),
      update: async (id: number, p: { title: string; color: string }) => { const g = groups.find((x) => x.id === id)!; g.title = p.title; g.color = p.color; },
    },
    tabs: {
      query: async (q: { groupId?: number }) => tabs.filter((t) => q.groupId === undefined || t.groupId === q.groupId),
      get: async (id: number) => { const t = tabs.find((x) => x.id === id); if (!t) throw new Error('no tab'); return t; },
      group: async (o: { tabIds: number[]; groupId?: number; createProperties?: { windowId: number } }) => {
        let id = o.groupId;
        if (id === undefined) { id = 100 + groups.length; groups.push({ id, title: '', windowId: o.createProperties!.windowId }); }
        for (const t of tabs) if (o.tabIds.includes(t.id)) t.groupId = id;
        return id;
      },
      ungroup: async (ids: number[]) => { for (const t of tabs) if (ids.includes(t.id)) t.groupId = -1; },
      update: async (id: number, p: { url: string }) => {
        const t = tabs.find((x) => x.id === id)!;
        t.url = p.url; t.title = 'Opened';
        setTimeout(() => { for (const l of updatedListeners) l(id, { status: 'complete' }); }, 5);
      },
      onUpdated: { addListener: (l: (id: number, info: { status?: string }) => void) => updatedListeners.add(l), removeListener: (l: (id: number, info: { status?: string }) => void) => updatedListeners.delete(l) },
    },
    debugger: {
      attach: async (t: { tabId: number }) => { attachedLog.push(t.tabId); },
      detach: async (t: { tabId: number }) => { detachedLog.push(t.tabId); },
      sendCommand: async (t: { tabId: number }, method: string, params: Record<string, unknown>) => {
        cdpSent.push(`${t.tabId} ${method}`);
        // The sign-in form (isolated world → password field → host check → username field → fill → submit).
        const form = forms[t.tabId];
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: `frame-${t.tabId}` } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
        // A step removes its own drawing by id (elanousCursorRemovers[token]); a full hide removes every drawing.
        if (method === 'Runtime.evaluate' && /^globalThis\.elanousCursorRemovers\?\.\[\d+\]\?\.\(\)$|removeElanousCursor\?\.\(\)$/.test(String(params.expression))) { cdpSent.push(`${t.tabId} cursor-removed`); return {}; }
        if (method === 'Runtime.evaluate' && params.contextId === 42 && String(params.expression).includes('attachShadow')) {
          return { result: { value: true } };
        }
        if (method === 'Runtime.evaluate' && params.contextId === 42) return form ? { result: { objectId: 'pw', subtype: 'node' } } : { result: { subtype: 'null', type: 'object' } };
        if (method === 'Runtime.callFunctionOn' && form) {
          const fn = String(params.functionDeclaration);
          if (fn.includes('location.hostname')) return { result: { value: new URL(tabs.find((x) => x.id === t.tabId)!.url).hostname } };
          if (fn.includes('compareDocumentPosition')) return { result: { objectId: 'user', subtype: 'node' } };
          if (fn.includes('dispatchEvent')) {
            const value = String((params.arguments as Array<{ value: unknown }>)[0]!.value);
            if (params.objectId === 'pw') form.password = value; else form.username = value;
            return { result: { value: true } };
          }
          if (fn.includes('requestSubmit')) { form.submitted = true; return { result: { value: true } }; }
        }
        if (method === 'Runtime.releaseObject') return {};
        if (method === 'Accessibility.getFullAXTree' && form) return { nodes: [{ nodeId: '1', role: { value: 'textbox' }, name: { value: 'Username' } }, { nodeId: '2', role: { value: 'textbox' }, name: { value: 'Password' } }] };
        if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: '1', role: { value: 'heading' }, name: { value: 'Pull requests' } }] };
        // The post-preview identity check (`const check = "<key>"`) finds the same element in this fake page.
        if (method === 'Runtime.evaluate' && String(params.expression).includes('querySelector')) return { result: { value: { x: 10, y: 20, w: 5, h: 5, tag: 'a', type: '', editable: false, kind: 'navigation', ...(/const check = "/.test(String(params.expression)) ? { same: true } : {}) } } };
        return {};
      },
    },
  };
  return { chrome, groups, store, cdpSent, attachedLog, detachedLog };
}

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (!cond()) { if (Date.now() - start > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 10)); }
};

let hub: CompanionHub | null = null;
afterEach(() => { hub?.stop(); hub = null; setCompanionToolDeps(null); });

describe('the extension copy of the policy', () => {
  test('policy.js equals graphs/policies/browser-companion.yaml', () => {
    const p = parseCompanionPolicy(shippedPack);
    expect(POLICY.port).toBe(p.hub.port);
    expect(POLICY.groupTitle).toBe(p.consent.groupTitle);
    expect(POLICY.groupColor).toBe(p.consent.groupColor);
    expect(POLICY.refusedUrlPrefixes).toEqual([...p.consent.refusedUrlPrefixes]);
    expect(POLICY.cdpDeniedMethods).toEqual([...p.cdpDeniedMethods]);
    expect(POLICY.cdpDeniedDomains).toEqual([...p.cdpDeniedDomains]);
  });

  test('manifest: MV3, debugger + tab groups + side panel, loopback only', () => {
    const m = JSON.parse(readFileSync(join(EXT_DIR, 'manifest.json'), 'utf8'));
    expect(m.manifest_version).toBe(3);
    expect(m.permissions).toEqual(['debugger', 'tabs', 'tabGroups', 'storage', 'sidePanel']);
    expect(m.host_permissions).toEqual(['http://127.0.0.1/*']);
  });
});

describe('scene: hub ⇄ extension ⇄ tools', () => {
  test('pair → share → read/click/open in the shared tab only → refusals → Stop', async () => {
    const home = mkdtempSync(join(tmpdir(), 'eln-companion-'));
    const logs: string[] = [];
    hub = new CompanionHub({ home, port: 0, log: (l) => logs.push(l) });
    const { port, code } = hub.start();
    const disc = join(home, '.elanous', 'companion', 'hub.json');
    expect(statSync(disc).mode & 0o777).toBe(0o600);

    const tabs: Tab[] = [
      { id: 7, url: 'https://github.com/pulls', title: 'Pull requests', groupId: -1, windowId: 1, active: true },
      { id: 8, url: 'https://mail.example.com/', title: 'Mail', groupId: -1, windowId: 1, active: false },
      { id: 9, url: 'chrome://settings', title: 'Settings', groupId: -1, windowId: 1, active: false },
    ];
    const f = fakeChrome(tabs);
    class ExtSocket extends WebSocket { constructor(url: string) { super(url, { headers: { origin: 'chrome-extension://elanous-test' } } as unknown as string[]); } }
    const ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: 'Chrome', version: '0.4.6' });
    setCompanionToolDeps({ home: () => home, screenshotDir: () => join(home, 'shots') });
    const tool = (id: string) => COMPANION_BROWSER_RUNTIMES.find((r) => r.id === id)!;
    const call = (id: string, args: Record<string, unknown> = {}) => tool(id).run(args, { surface: 'mcp' }) as Promise<Record<string, unknown>>;

    // Not paired yet: the tool says what the person must do.
    expect((await call('companion_browser_tabs')).code).toBe('not-paired');
    // `companion status` reads the live code from state (no need to read the serve log) — only while nothing is paired.
    const unpaired = await call('companion_browser_state');
    expect((unpaired.pairing as { code: string }).code).toBe(code);
    expect(Number.isFinite(Date.parse((unpaired.pairing as { expiresAt: string }).expiresAt))).toBe(true);

    // A wrong code is refused; the right one pairs and the token is saved in the extension.
    await ext.connect('000000' === code ? '111111' : '000000');
    await waitFor(() => ext.status().error !== '');
    expect(ext.status().paired).toBe(false);
    await ext.connect(code);
    await waitFor(() => ext.status().paired);
    expect(typeof f.store.elanousToken).toBe('string');
    expect(logs).toContain('[companion] paired a new extension');
    expect((await call('companion_browser_state')).pairing).toBeUndefined();

    // Nothing shared yet.
    expect((await call('companion_browser_tabs')).output).toBe('no tab is shared yet — ask the person to press «Share this tab» in the Elanous side panel');

    // The person shares tab 7 (and tries to share chrome://settings, which is refused).
    expect(await ext.share(7)).toEqual({ ok: true });
    expect(await ext.share(9)).toEqual({ ok: false, error: 'pages under chrome:// are never driven' });
    expect(f.groups).toEqual([{ id: 100, title: 'Elanous', windowId: 1, color: 'yellow' }]);

    const listed = await call('companion_browser_tabs');
    expect(listed.tabs).toEqual([{ id: 7, url: 'https://github.com/pulls', title: 'Pull requests', active: true }]);
    expect(listed.unsharedTabs).toBe(2);

    const snap = await call('companion_browser_snapshot');
    expect(snap.output).toBe('heading "Pull requests"\n(page · tab 7 https://github.com/pulls «Pull requests»)');
    const clicked = await call('companion_browser_click', { selector: '#merge' });
    expect(clicked).toMatchObject({ ok: true, cursor: 'cursor_shown' });
    expect(f.cdpSent).toContain('7 Input.dispatchMouseEvent');
    // AGENT-CURSOR: the marker goes shortly after the step's receipt (not after the full dwell).
    await new Promise((resolve) => setTimeout(resolve, desktopPolicy.spaces.cursor.clear_after_receipt_ms + 50));
    expect(f.cdpSent).toContain('7 cursor-removed');
    expect(f.attachedLog).toEqual([7]);

    const opened = await call('companion_browser_navigate', { url: 'https://github.com/notifications' });
    expect(opened.output).toBe('opened https://github.com/notifications «Opened» in shared tab 7');

    // Refusals: an unshared tab, chrome:// navigation, and a cookie-reading CDP command (stopped at the hub AND the extension).
    expect((await call('companion_browser_snapshot', { tabId: 8 })).code).toBe('not-shared');
    expect((await call('companion_browser_navigate', { url: 'chrome://settings' })).code).toBe('refused');
    await expect(hub.cdpFor(7)('Network.getAllCookies', {})).rejects.toThrow('Network.getAllCookies is not allowed');
    expect(await ext.handleRequest({ op: 'cdp', tabId: 7, method: 'Storage.getCookies' })).toEqual({ ok: false, code: 'refused', error: 'Storage.getCookies is not allowed: it reaches other sites or tabs' });
    expect(f.cdpSent.some((c) => c.includes('Cookies'))).toBe(false);

    // Stop: every tab detached and ungrouped; the agent sees nothing shared.
    await ext.stop();
    expect(f.detachedLog).toEqual([7]);
    expect(tabs[0]!.groupId).toBe(-1);
    expect((await call('companion_browser_tabs')).tabs).toEqual([]);

    // State + the token reconnects without a code.
    expect((await call('companion_browser_state')).output).toBe('the Elanous extension is connected (Chrome) · shared tabs: 0');
  });

  test('no hub → the tool says how to start it', async () => {
    setCompanionToolDeps({ home: () => mkdtempSync(join(tmpdir(), 'eln-nohub-')) });
    const out = await COMPANION_BROWSER_RUNTIMES.find((r) => r.id === 'companion_browser_state')!.run({}, { surface: 'mcp' }) as Record<string, unknown>;
    expect(out.code).toBe('hub-not-running');
  });
});

describe('scene: «sign in here» from the vault (ELANOUS-BROWSER-EXT-ACCOUNT)', () => {
  test('ask once → Always remembered → no second question; Don\'t allow fills nothing; refusals say who acts; values never leak', async () => {
    const home = mkdtempSync(join(tmpdir(), 'eln-companion-fill-'));
    const logs: string[] = [];
    // The fake vault seam (test universe): the real `eln secret` store is never opened.
    const saved: Record<string, { username?: string; password?: string }> = {
      'github.com': { username: 'octo-person', password: 'Gh-pass-7731!' },
      'gitlab.com': { username: 'lab-person', password: 'Gl-pass-5520!' },
    };
    const reads: string[] = [];
    const vault = {
      has: async (host: string) => ({ username: Boolean(saved[host]?.username), password: Boolean(saved[host]?.password) }),
      read: async (host: string) => { reads.push(host); return saved[host] ?? {}; },
    };
    hub = new CompanionHub({ home, port: 0, log: (l) => logs.push(l), vault });
    const { port, code } = hub.start();

    const tabs: Tab[] = [
      { id: 7, url: 'https://github.com/login', title: 'Sign in to GitHub', groupId: -1, windowId: 1, active: true },
      { id: 8, url: 'https://github.com/settings', title: 'Settings', groupId: -1, windowId: 1, active: false },
      { id: 10, url: 'https://gitlab.com/users/sign_in', title: 'Sign in · GitLab', groupId: -1, windowId: 1, active: false },
      { id: 11, url: 'http://intranet.example.com/login', title: 'Intranet', groupId: -1, windowId: 1, active: false },
      { id: 12, url: 'https://news.example.org/login', title: 'News', groupId: -1, windowId: 1, active: false },
    ];
    const forms: Record<number, Form> = {
      7: { username: '', password: '', submitted: false },
      8: { username: '', password: '', submitted: false },
      10: { username: '', password: '', submitted: false },
      11: { username: '', password: '', submitted: false },
      12: { username: '', password: '', submitted: false },
    };
    const f = fakeChrome(tabs, forms);
    class ExtSocket extends WebSocket { constructor(url: string) { super(url, { headers: { origin: 'chrome-extension://elanous-test' } } as unknown as string[]); } }
    const ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: 'Chrome', version: '0.4.6' });
    setCompanionToolDeps({ home: () => home });
    const results: Array<Record<string, unknown>> = [];
    const call = async (args: Record<string, unknown>) => {
      const out = await COMPANION_BROWSER_RUNTIMES.find((r) => r.id === 'companion_browser_fill_credential')!.run(args, { surface: 'mcp' }) as Record<string, unknown>;
      results.push(out);
      return out;
    };

    // The person in the side panel: every question is recorded, then answered from this queue.
    const questions: Array<{ host: string; message: string; detail: string; buttons: Record<string, string> }> = [];
    const answers: string[] = [];
    let lastAsked: unknown = null;
    ext.subscribe((st) => {
      if (st.consent && st.consent !== lastAsked) {
        lastAsked = st.consent;
        const q = st.consent;
        questions.push({ host: q.host, message: q.message, detail: q.detail, buttons: q.buttons });
        const answer = answers.shift();
        if (answer) setTimeout(() => ext.answerConsent(answer), 5);
      }
    });

    await ext.connect(code);
    await waitFor(() => ext.status().paired);
    for (const id of [7, 10, 11, 12]) expect(await ext.share(id)).toEqual({ ok: true });

    // 1. github.com: the side panel asks; the person answers «Always allow»; both fields filled and the form submitted.
    answers.push('always');
    const first = await call({ tabId: 7, submit: true });
    expect(first.ok).toBe(true);
    expect(first.filled).toEqual(['username', 'password']);
    expect(first.host).toBe('github.com');
    expect(first.submitted).toBe(true);
    expect(first.output).toBe('filled the saved username and password for github.com and submitted the form · tab 7 https://github.com/login «Sign in to GitHub» — you never see the values; take a snapshot to see where the page went');
    expect(questions).toEqual([{
      host: 'github.com',
      message: 'Fill your saved sign-in for github.com?',
      detail: 'Elanous fills your saved username and password for github.com into this tab. The agent never sees it.',
      buttons: { once: 'Allow once', always: 'Always allow', deny: "Don't allow" },
    }]);
    expect(forms[7]).toEqual({ username: 'octo-person', password: 'Gh-pass-7731!', submitted: true });
    expect(ext.status().consent).toBeNull();
    const consentFile = join(home, '.elanous', 'companion', 'site-consent.json');
    expect(statSync(consentFile).mode & 0o777).toBe(0o600);
    expect(Object.keys(JSON.parse(readFileSync(consentFile, 'utf8')).sites)).toEqual(['github.com']);

    // 2. «Always» is remembered: the second fill asks nothing.
    forms[7] = { username: '', password: '', submitted: false };
    const second = await call({ tabId: 7 });
    expect(second.filled).toEqual(['username', 'password']);
    expect(second.submitted).toBe(false);
    expect(questions).toHaveLength(1);
    expect(forms[7]!.password).toBe('Gh-pass-7731!');

    // 3. gitlab.com: «Don't allow» → nothing filled, the vault value is never read; asked again → refused without a question.
    answers.push('deny');
    const declined = await call({ tabId: 10 });
    expect(declined.ok).toBe(false);
    expect(declined.code).toBe('consent-denied');
    expect(declined.error).toBe('the person did not allow the saved sign-in for gitlab.com — nothing was filled; they sign in in the shared tab themselves');
    expect(forms[10]).toEqual({ username: '', password: '', submitted: false });
    expect(reads).toEqual(['github.com', 'github.com']);
    expect((await call({ tabId: 10 })).code).toBe('consent-denied');
    expect(questions).toHaveLength(2);

    // 4. Refusals with a sentence: an unshared tab, an http page, a site with no saved sign-in.
    const unshared = await call({ tabId: 8 });
    expect(unshared.code).toBe('not-shared');
    expect(unshared.error).toBe('tab 8 is not shared with Elanous — the person shares it from the Elanous side panel («Share this tab»)');
    const http = await call({ tabId: 11 });
    expect(http.code).toBe('refused');
    expect(http.error).toBe('saved sign-ins are only filled over https (this page is http) — hand this step to the person: ask them to sign in in the shared tab themselves');
    const none = await call({ tabId: 12 });
    expect(none.code).toBe('no-credential');
    expect(none.error).toBe('no saved sign-in for news.example.org — hand this step to the person: ask them to sign in in the shared tab themselves (they can save one for next time with «eln secret set site:news.example.org:password»)');
    expect(forms[8]!.password + forms[11]!.password + forms[12]!.password).toBe('');
    expect(questions).toHaveLength(2);

    // 5. A question nobody answers closes itself as «timeout» (= not allowed, nothing stored).
    expect(await ext.handleRequest({ op: 'consent', tabId: 7, host: 'github.com', question: {}, waitMs: 10 })).toEqual({ ok: true, result: { answer: 'timeout' } });

    // 6. The values are nowhere the agent or a log can reach: tool results, hub log lines, a snapshot, any file under home.
    const snap = await COMPANION_BROWSER_RUNTIMES.find((r) => r.id === 'companion_browser_snapshot')!.run({ tabId: 7 }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(snap.output).toBe('textbox "Username"\ntextbox "Password"\n(page · tab 7 https://github.com/login «Sign in to GitHub»)');
    const files: string[] = [];
    const walk = (dir: string) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else files.push(readFileSync(p, 'latin1')); } };
    walk(home);
    expect(files.length).toBeGreaterThan(1);
    const seen = JSON.stringify([results, snap, logs, files]);
    for (const value of ['octo-person', 'Gh-pass-7731!', 'lab-person', 'Gl-pass-5520!']) expect(seen.includes(value)).toBe(false);
    expect(logs).toContain('[companion] sign-in consent host=github.com answer=always');
    expect(logs).toContain('[companion] sign-in filled host=github.com fields=username,password submitted=true');
    expect(logs).toContain('[companion] sign-in consent host=gitlab.com answer=deny');
  });
});
