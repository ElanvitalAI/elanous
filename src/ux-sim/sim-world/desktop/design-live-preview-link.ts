// DESIGN-LIVE-PREVIEW-LINK — real BrowserPane + real Design link wire (src/design/browser-link.ts lines through
// DesignBrowserLink) with fake Electron. Selecting a design layer linked to a page element brings that page up:
//   C1 a linked layer on a local preview server opens it in a NEW person tab — the page the person was on is not navigated
//   C2 the same selection re-sent never yanks the view · another element on the same page selects the open tab (no new tab)
//   E1 a non-preview address (public site · credentialed · a private-looking but public address) → refused, a note, no tab
//   E2 private networks and named policy hosts are previews · E3 policy unreadable → refused · E4 browser closed → nothing
// No shadow mode: the outcome is the pane's own tab state.
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig } from './fake-desktop-browser.js';
import { DesignBrowserLink } from '../../../../apps/desktop/src/design/browser-link.js';
import { designPageLine } from '../../../design/browser-link.js';
import { isPreviewServerUrl } from '../../../../apps/desktop/src/browser-design-preview.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LIVE-PREVIEW-LINK',
  title: 'A linked design layer brings its local preview page up in a person tab; public pages are refused; nothing navigates the person',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const r = rig(ctx.universeRoot);
    const pane = r.pane as any;
    r.pane.openForPerson('https://news.example/today');
    const link = new DesignBrowserLink({ pane: () => r.pane, appPage: () => ({ executeJavaScript: async () => true }) });
    link.handleConsole(designPageLine({ kind: 'hello' }));
    const select = (selector: string | null, url?: string) => link.handleConsole(designPageLine({ kind: 'highlight', selector, ...(url ? { url } : {}) }));
    const urls = () => pane.livePersonTabs().map((t: any) => t.view.webContents.getURL());
    const shownUrl = () => pane.tab(pane.shown)?.view.webContents.getURL();
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

    // C1 · linked layer on a local preview → a new person tab, shown; the news page is untouched.
    select('#cta', 'http://localhost:5173/signup');
    await tick();
    check('linked layer opens its local preview in a new person tab', JSON.stringify(urls()) === '["https://news.example/today","http://localhost:5173/signup"]' && shownUrl() === 'http://localhost:5173/signup');

    // C2 · the person goes back to the news tab; the editor re-sends the same selection → the view stays.
    r.pane.selectPersonTab(0);
    select('#cta', 'http://localhost:5173/signup');
    await tick();
    check('the same selection re-sent does not move the person', shownUrl() === 'https://news.example/today' && urls().length === 2);
    // Another element on the same page → the open preview tab is selected, no new tab.
    select('form .email', 'http://localhost:5173/signup');
    await tick();
    check('another element on the same page selects the open tab', shownUrl() === 'http://localhost:5173/signup' && urls().length === 2);

    // E1 · public / credentialed / public-but-private-looking addresses → refused with a note, no tab, view unchanged.
    for (const url of ['https://shop.example/cart', 'http://user:pw@localhost:5173/', 'http://172.32.0.1:3000/']) {
      select('#buy', url);
      await tick();
    }
    check('non-preview addresses are refused: no tab, a note', urls().length === 2 && shownUrl() === 'http://localhost:5173/signup' && lastToolbarState(r, 'note') === 'Design previews open only on a local preview server');

    // E2 · the policy's categories and named hosts (the pure rule, literal expectations).
    const rules = { loopback: true, privateNetworks: true, hosts: ['devbox'] };
    const table: Array<[string, boolean]> = [
      ['http://127.0.0.2:8080/', true], ['http://app.localhost:3000/', true], ['http://[::1]:5173/', true],
      ['http://10.1.2.3/', true], ['http://172.16.0.9/', true], ['http://192.168.0.7:3000/', true], ['http://[fd12::1]/', true],
      ['http://devbox:8080/', true], ['http://172.32.0.1/', false], ['https://example.com/', false], ['file:///tmp/x.html', false],
      ['http://localhost.example.com/', false], ['not a url', false],
      // r1 edge ③: case is not identity · a trailing-dot or unspecified address fails closed · named hosts are allowed by NAME
      // (whatever their DNS answers — the person named them in the policy).
      ['http://LOCALHOST:3000/', true], ['http://DEVBOX:8080/', true], ['http://localhost.:3000/', false], ['http://0.0.0.0:3000/', false],
      ['http://127.0.0.1:5173.evil.example/', false], ['http://[::ffff:8.8.8.8]/', false],
    ];
    const wrong = table.filter(([u, want]) => isPreviewServerUrl(u, rules) !== want).map(([u]) => u);
    check('preview rule: loopback · private networks · named hosts, nothing else', wrong.length === 0);
    check('a category switched off in the policy is not a preview', !isPreviewServerUrl('http://10.1.2.3/', { ...rules, privateNetworks: false }) && !isPreviewServerUrl('http://localhost:1/', { ...rules, loopback: false }));
    select('#lan', 'http://192.168.0.7:3000/');
    await tick();
    check('a private-network preview opens through the real pane', urls().length === 3 && shownUrl() === 'http://192.168.0.7:3000/');

    // E5 (r1 must1) · the browser adds or drops ONE trailing «/» (a bare origin, /signup/): the open tab is selected — never a
    // second tab for the same page.
    select('#lan2', 'http://192.168.0.7:3000');
    await tick();
    select('#cta2', 'http://localhost:5173/signup/');
    await tick();
    check('the same page with or without its trailing slash selects the open tab, no new tab', urls().length === 3 && shownUrl() === 'http://localhost:5173/signup');
    // E5b (r1b must1) · hash routes are different screens: #/orders and #/settings are two tabs, never one.
    select('#orders', 'http://localhost:5173/app#/orders');
    await tick();
    select('#settings', 'http://localhost:5173/app#/settings');
    await tick();
    check('two hash routes are two tabs; the second route is shown', urls().length === 5 && shownUrl() === 'http://localhost:5173/app#/settings');
    select('#orders2', 'http://localhost:5173/app#/orders');
    await tick();
    check('going back to a route selects its own tab', urls().length === 5 && shownUrl() === 'http://localhost:5173/app#/orders');

    // E6 (r1 edge ①) · the policy comes first: a public page the person is ALREADY looking at is still refused with a note.
    r.pane.selectPersonTab(0);
    pane.pushState({ note: '' });
    select('#news', 'https://news.example/today');
    await tick();
    check('a public page already shown is refused with a note, the view stays', urls().length === 5 && shownUrl() === 'https://news.example/today'
      && lastToolbarState(r, 'note') === 'Design previews open only on a local preview server');

    // E3 · the policy cannot be read → refused.
    const policy = pane.policy;
    pane.policy = { ...policy, designPreview: undefined };
    select('#x', 'http://localhost:4000/');
    await tick();
    pane.policy = policy;
    check('unreadable policy refuses', urls().length === 5 && !urls().includes('http://localhost:4000/'));

    // E4 · the browser is closed → nothing opens.
    r.pane.hide();
    select('#y', 'http://localhost:4001/');
    await tick();
    check('closed browser: nothing opens', !urls().includes('http://localhost:4001/'));

    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
