// BROWSER-OAUTH-ADAPTER (대표 12-06 20:2x «이제 엘라누스 브라우저가 있으니 데스크톱에서는 자체 브라우저로») — sim scene over the REAL
// BrowserPane (bridge action `oauth`) with the fake desktop devices and a scripted sign-in site, plus the REAL body-login browser
// order (desktop → Aside → the person).
// Done-when: The desktop browser approves a sign-in in a hidden tab — account chooser → consent → the loopback callback is
//            returned and its navigation cancelled; nothing is put on screen; the hidden tab closes.
// Done-when: A provider popup (window.opener) is followed in a hidden window and its callback is caught there too.
// Done-when: A 2-step / password page, an unknown page, and an ambiguous chooser end with human / ambiguous — the page waits in
//            the person's tabs («… needs you») and is never typed into.
// Done-when: Bad requests (http URL · no callback hosts) and a second run at once are refused.
// Done-when: body login tries the desktop browser first, Aside when no desktop runs, and sends the link to the person last.
import { join } from 'node:path';
import { OAUTH_FACTS_EXPRESSION, type OAuthPageFacts } from '../../../browser-shared/browser-oauth.js';
import { BrowserActionError } from '../../../browser-shared/browser-agent-actions.js';
import { approveInOrder, loadBodyLoginPolicy, type ApproveVerdict } from '../../../kit/body-login/index.js';
import { desktopDriver } from '../../../kit/body-login/live.js';
import type { SimWorldScenario } from '../types.js';
import { Emitter, FakeWebContents, rig, type FakeView, type Rig } from './fake-desktop-browser.js';

interface SitePage { facts: Partial<OAuthPageFacts>; next?: Record<string, string>; popup?: Record<string, string> }
type Site = Record<string, SitePage>;
const CB = 'http://localhost:47213/oauth2callback?code=abc&state=s1';

/** A scripted provider: each page reports facts; a click on a label goes to the next URL (or opens a popup). */
export function installSite(site: Site): () => void {
  type Exec = (this: FakeWebContents, code: string) => Promise<unknown>;
  const proto = FakeWebContents.prototype as unknown as { loadURL: FakeWebContents['loadURL']; executeJavaScript: Exec };
  const { loadURL, executeJavaScript } = proto;
  const go = (wc: FakeWebContents, url: string) => {
    let prevented = false;
    wc.emit('will-redirect', { preventDefault: () => { prevented = true; } }, url);
    if (!prevented) { wc.url = url; wc.loads.push(url); }
  };
  proto.loadURL = async function (this: FakeWebContents, url: string) { if (site[url] || url.startsWith('http://localhost')) { go(this, url); return; } return loadURL.call(this, url); };
  proto.executeJavaScript = async function (this: FakeWebContents, code: string) {
    const page = site[this.url];
    if (code === OAUTH_FACTS_EXPRESSION) {
      if (!page) return null;
      return { title: 'Sign in', text: '', buttons: [], accounts: [], chooser: false, ...page.facts };
    }
    const m = /const want = ("(?:[^"\\]|\\.)*");/.exec(code);
    if (m && page) {
      const want = JSON.parse(m[1]!) as string;
      const key = Object.keys({ ...page.next, ...page.popup }).find((k) => k === want || k.toLowerCase().includes(want.toLowerCase()) || want.toLowerCase().includes(k.toLowerCase()));
      if (!key) return false;
      if (page.popup?.[key]) {
        const target = page.popup[key]!;
        const answer = (this as unknown as { openHandler: ((d: { url: string }) => { action: string }) | null }).openHandler?.({ url: target });
        if (answer?.action === 'allow') {
          const child = new Emitter() as Emitter & { webContents: FakeWebContents; isDestroyed(): boolean; close(): void; closed?: boolean };
          child.webContents = new FakeWebContents('persist:elanous-browser');
          child.isDestroyed = () => child.closed === true;
          child.close = () => { child.closed = true; };
          this.emit('did-create-window', child);
          go(child.webContents, target);
        }
        return true;
      }
      go(this, page.next![key]!);
      return true;
    }
    return executeJavaScript.call(this, code);
  };
  return () => { proto.loadURL = loadURL; proto.executeJavaScript = executeJavaScript; };
}

const req = (extra: Record<string, unknown> = {}) => ({
  url: 'https://accounts.example/o/oauth2/auth?client_id=fixture&redirect_uri=http%3A%2F%2Flocalhost%3A47213%2Foauth2callback',
  callbackHosts: ['localhost', '127.0.0.1'], account: 'ceo@example.com',
  approveButtons: ['Continue with Google', 'Continue', 'Allow'], autoHosts: ['accounts.example'], humanMarkers: ['2-Step Verification', 'Enter your password'], label: 'Signing in to agy on build-host', ...extra,
});
const fastRig = (home: string): Rig => { const r = rig(home);
  // Synthetic trusted policy for the adapter's two successful app requests.
  Object.assign(r.pane['policy'].oauth, { allowedApps: [
    { authorization_url: 'https://accounts.example/o/oauth2/auth', client_id: 'fixture', redirect_uri: 'http://localhost:47213/oauth2callback', scopes: [] },
    { authorization_url: 'https://accounts.example/popup-start', client_id: 'fixture', redirect_uri: 'http://localhost:47213/oauth2callback', scopes: [] },
  ] });
 (r.pane as unknown as { oauthSleep: (ms: number) => Promise<void> }).oauthSleep = async () => {}; return r; };
const oauthView = (r: Rig, before: number): FakeView | undefined => r.views.slice(before).find((v) => v.webContents.loads.some((u) => u.startsWith('https://accounts.example')));
async function refusal(p: Promise<unknown>): Promise<string> { try { await p; return 'none'; } catch (err) { return err instanceof BrowserActionError ? err.code : String(err); } }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-OAUTH-ADAPTER',
  title: 'Sign-ins approved in the desktop browser (hidden tab) first, Aside next, the person last',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const start = req().url;
    const site: Site = {
      [start]: { facts: { chooser: true, accounts: ['CEO ceo@example.com', 'Other other@example.com'], buttons: ['CEO ceo@example.com', 'Other other@example.com', 'Use another account'] }, next: { 'ceo@example.com': 'https://accounts.example/consent' } },
      'https://accounts.example/consent': { facts: { title: 'Sign in to Antigravity', buttons: ['Cancel', 'Continue'] }, next: { Continue: CB } },
      'https://accounts.example/2fa': { facts: { title: 'Verify', text: '2-Step Verification — check your phone', buttons: ['Try another way'] } },
      'https://elsewhere.example/landing': { facts: { title: 'Somewhere else', buttons: ['Continue'] }, next: { Continue: CB } },
      'https://accounts.example/odd': { facts: { title: 'Odd page', buttons: ['Something else'] } },
      'https://accounts.example/popup-start?client_id=fixture&redirect_uri=http%3A%2F%2Flocalhost%3A47213%2Foauth2callback': { facts: { title: 'claude.ai', buttons: ['Continue with Google'] }, popup: { 'Continue with Google': 'https://accounts.example/popup-consent' } },
      'https://accounts.example/popup-consent': { facts: { title: 'Allow?', buttons: ['Allow'] }, next: { Allow: 'http://127.0.0.1:5555/callback?code=p' } },
    };
    const restore = installSite(site);
    try {
      // 1 · the happy path: chooser → consent → the callback (navigation cancelled), nothing on screen, the tab closes.
      {
        const r = fastRig(join(ctx.universeRoot, 'home-1'));
        const before = r.views.length;
        const out = await r.pane.agentAction('oauth', req());
        const v = oauthView(r, before)!;
        check('the desktop browser returns the loopback callback', { kind: out.kind, url: out.url }, { kind: 'callback', url: CB });
        check('the callback page is never loaded here; the hidden tab closes; nothing opens on screen', {
          loadedCallback: v.webContents.loads.some((u) => u.startsWith('http://localhost')), closed: v.webContents.isDestroyed(), open: r.pane.isOpen(), shownTabs: r.pane['personTabs'].length,
        }, { loadedCallback: false, closed: true, open: false, shownTabs: 0 });
        check('the progress steps come back for the chat line', { label: out.label, steps: out.steps }, { label: 'Signing in to agy on build-host', steps: ['opening the sign-in page', 'choosing the account', 'pressing «Continue»', 'approved'] });
      }
      // 2 · a provider popup is followed hidden; its callback is caught there.
      {
        const r = fastRig(join(ctx.universeRoot, 'home-2'));
        const out = await r.pane.agentAction('oauth', req({ url: 'https://accounts.example/popup-start?client_id=fixture&redirect_uri=http%3A%2F%2Flocalhost%3A47213%2Foauth2callback' }));
        check('a popup sign-in is followed and its callback caught', { kind: out.kind, url: out.url }, { kind: 'callback', url: 'http://127.0.0.1:5555/callback?code=p' });
        const none = await r.pane.agentAction('oauth', req({ autoHosts: [] }));
        check('without provider hosts nothing is pressed', none.kind, 'human');
      }
      // 3 · pages that need the person: 2-step · unknown page · ambiguous chooser.
      {
        const r = fastRig(join(ctx.universeRoot, 'home-3'));
        const out = await r.pane.agentAction('oauth', req({ url: 'https://accounts.example/2fa' }));
        check('a 2-step page is the person\'s — the tab waits in their tabs, not shown', {
          kind: out.kind, detail: out.detail, kept: r.pane['personTabs'].length, open: r.pane.isOpen(), cont: typeof out.continue === 'string',
        }, { kind: 'human', detail: '2-Step Verification', kept: 1, open: false, cont: true });
        // Opening the browser shows the waiting page (the person's own tab); the toolbar then says what it waits for.
        // The person finishes the 2-step page in that tab: the provider sends it to the callback → read with `pending`.
        const waiting = await r.pane.agentAction('oauth', { pending: out.pending });
        const keptWc = r.pane['tabs'].human!.view.webContents as unknown as FakeWebContents;
        keptWc.emit('will-redirect', { preventDefault() {} }, CB);
        const done = await r.pane.agentAction('oauth', { pending: out.pending });
        check('after the person finishes it, the callback is read with the pending id', { waiting: waiting.kind, done: done.kind, url: done.url }, { waiting: 'human', done: 'callback', url: CB });
        r.pane.show(false);
        check('opening the browser shows the waiting sign-in page', r.pane['tabs'].human?.view.webContents.getURL(), 'https://accounts.example/2fa');
        const off = await r.pane.agentAction('oauth', req({ url: 'https://elsewhere.example/landing' }));
        check('a page outside the provider\'s hosts is never clicked — it is the person\'s', { kind: off.kind, detail: off.detail }, { kind: 'human', detail: 'a page outside the sign-in (elsewhere.example)' });
        const odd = await r.pane.agentAction('oauth', req({ url: 'https://accounts.example/odd', maxSteps: 2 }));
        check('an unknown page goes to the person after the idle looks', { kind: odd.kind, named: String(odd.detail).includes('Odd page') }, { kind: 'human', named: true });
        const amb = await r.pane.agentAction('oauth', req({ account: null }));
        check('a chooser without a single matching account is ambiguous', { kind: amb.kind, detail: amb.detail }, { kind: 'ambiguous', detail: '(no account given)' });
      }
      // 4 · refusals.
      {
        const r = fastRig(join(ctx.universeRoot, 'home-4'));
        check('an http sign-in URL is refused', await refusal(r.pane.agentAction('oauth', req({ url: 'http://accounts.example/x' }))), 'bad-request');
        check('a request without callback hosts is refused', await refusal(r.pane.agentAction('oauth', req({ callbackHosts: [] }))), 'bad-request');
        const slow = r.pane.agentAction('oauth', req({ url: 'https://accounts.example/odd', maxSteps: 3 }));
        check('a second sign-in at once is refused', await refusal(r.pane.agentAction('oauth', req())), 'bad-request');
        await slow;
      }
    } finally {
      restore();
    }

    // 5 · body login's browser order: desktop → Aside → the person.
    const cb: ApproveVerdict = { kind: 'callback', url: CB };
    const down: ApproveVerdict = { kind: 'unavailable', detail: 'not running' };
    const calls: string[] = [];
    const drive = (name: string, v: ApproveVerdict) => async () => { calls.push(name); return v; };
    const a = await approveInOrder(['desktop', 'aside', 'human'], { desktop: drive('desktop', cb), aside: drive('aside', cb), human: drive('human', down) }, 'u', null, 'l');
    check('the desktop browser answers first (Aside not asked)', { via: a.via, calls: [...calls] }, { via: 'desktop', calls: ['desktop'] });
    calls.length = 0;
    const b = await approveInOrder(['desktop', 'aside', 'human'], { desktop: drive('desktop', down), aside: drive('aside', cb), human: drive('human', down) }, 'u', null, 'l');
    check('no desktop → Aside', { via: b.via, calls: [...calls] }, { via: 'aside', calls: ['desktop', 'aside'] });
    calls.length = 0;
    const c = await approveInOrder(['desktop', 'aside', 'human'], { desktop: drive('desktop', down), aside: drive('aside', down), human: drive('human', { kind: 'human', detail: 'link sent' }) }, 'u', null, 'l');
    check('neither → the link to the person', { via: c.via, kind: c.verdict.kind }, { via: 'human', kind: 'human' });
    const d = await approveInOrder(['desktop'], { desktop: async () => { throw new Error('bridge refused'); } }, 'u', null, 'l');
    check('a driver that throws counts as unavailable', { via: d.via, kind: d.verdict.kind }, { via: 'none', kind: 'unavailable' });

    // 6 · body login's desktop driver: a page that needs the person → one line to them → the callback once they finish.
    {
      const policy = loadBodyLoginPolicy();
      const lines: string[] = [];
      const answers: Array<Record<string, unknown>> = [
        { ok: true, kind: 'human', detail: '2-Step Verification', pending: 'p1' },
        { ok: true, kind: 'human', detail: 'still waiting', pending: 'p1' },
        { ok: true, kind: 'callback', url: CB },
      ];
      const sent: Array<Record<string, unknown>> = [];
      let clock = 0;
      const driver = desktopDriver(policy, async (l) => { lines.push(l); return true; }, async (_n, a) => { sent.push(a); return answers.shift() ?? { ok: false }; }, async () => { clock += 1000; }, () => clock);
      const v = await driver('https://accounts.google.com/o/oauth2/auth', 'ceo@example.com', 'Signing in to agy on build-host');
      check('the desktop driver tells the person once and returns the callback they finished', {
        kind: v.kind, lines: lines.length, line: lines[0]?.startsWith('[sign in] Signing in to agy on build-host: the sign-in needs you') ?? false, polled: sent.slice(1).every((a) => a.pending === 'p1'), autoHosts: (sent[0]?.autoHosts as string[]).includes('accounts.google.com'),
      }, { kind: 'callback', lines: 1, line: true, polled: true, autoHosts: true });
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
