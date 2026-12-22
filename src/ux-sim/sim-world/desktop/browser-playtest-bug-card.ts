import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
// BROWSER-AGENT-PLAYTEST P1 — bug card model on a synthetic shop with two planted bugs. Explorer claims → cards filed only
// when a fresh replay reproduces them · an invented claim is marked «unreproducible» · cards survive a save/load as recipes ·
// after the fix the same recipes re-check to «fixed» · a foreign origin or too many steps is refused before the page is
// touched. The real module (src/browser-shared/browser-playtest.ts) runs; only the app is synthetic. No shadow mode.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { fileBugCard, parseBugCard, recheckBugCard, type BugCard, type PlaytestDriver, type PlaytestExpect, type PlaytestStep, type PlaytestView } from '../../../browser-shared/browser-playtest.js';

const APP = 'http://127.0.0.1:5173';

/** A tiny shop. Planted bugs (until `fixed`): «Add» adds 2 · the About link goes to /abuot (a 404).
 *  Also: «Partner offer» (#out) redirects off-site · /account carries a session in its URL and a secret in its text. */
function syntheticShop() {
  const app = { fixed: false, calls: [] as string[] };
  let path = '';
  let cart = 0;
  // «#flaky» (r1 must ② TOCTOU): the page reads as the shop once, then has redirected off-site on any later read.
  let redirectAfterOneRead = false;
  const pageOf = (p: string): PlaytestView => {
    if (p === '/') return { url: `${APP}/`, title: 'Shop', text: `Shop · Cart: ${cart} · [Add] · [About]` };
    if (p === '/about') return { url: `${APP}/about`, title: 'About us', text: 'We sell things.' };
    if (p === '/account') return { url: `${APP}/account?session=opaqueSecret#frag`, title: 'Account', text: 'Your API key ghp_abcdefghijklmnopqrstuvwxyz0123456789 · password=hunter2' };
    if (p === 'offsite') return { url: 'https://partner.example/landing', title: 'Partner', text: 'Welcome' };
    return { url: `${APP}${p}`, title: 'Not found', text: '404 · page not found' };
  };
  const driver: PlaytestDriver = {
    async reset() { app.calls.push('reset'); path = ''; cart = 0; },
    async step(s: PlaytestStep) {
      app.calls.push(s.kind === 'open' ? `open ${s.url}` : `${s.kind} ${s.selector}`);
      if (s.kind === 'open') path = new URL(s.url).pathname;
      else if (s.kind === 'click' && path === '/' && s.selector === '#add') cart += app.fixed ? 1 : 2;
      else if (s.kind === 'click' && path === '/' && s.selector === 'a.about') path = app.fixed ? '/about' : '/abuot';
      else if (s.kind === 'click' && path === '/' && s.selector === '#out') path = 'offsite';
      else if (s.kind === 'click' && path === '/' && s.selector === '#flaky') redirectAfterOneRead = true;
    },
    async view() {
      const page = pageOf(path);
      if (redirectAfterOneRead) { redirectAfterOneRead = false; path = 'offsite'; }
      return page;
    },
  };
  return { app, driver };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PLAYTEST-BUG-CARD',
  title: 'Playtest bug cards: filed only when reproduced, saved as recipes, re-checked after the fix, scope fail closed',
  async run(ctx) {
    const oldRoot = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
    const failures: string[] = [];
    // Everything the scene lets out (recorder events) is kept, so the secret sweep below covers the log as well.
    const emitted: string[] = [];
    const check = (name: string, pass: boolean) => {
      emitted.push(JSON.stringify({ name, pass }));
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const { app, driver } = syntheticShop();
    const scope = { origins: [APP], maxSteps: 8 };
    const claims = [
      { title: 'Add puts two items in the cart', steps: [{ kind: 'open', url: `${APP}/` }, { kind: 'click', selector: '#add' }] as PlaytestStep[], expect: { kind: 'text-includes', value: 'Cart: 1' } as const },
      { title: 'About link leads to a missing page', steps: [{ kind: 'open', url: `${APP}/` }, { kind: 'click', selector: 'a.about' }] as PlaytestStep[], expect: { kind: 'title-is', value: 'About us' } as const },
      // An invented claim: the page is fine.
      { title: 'Shop title is wrong', steps: [{ kind: 'open', url: `${APP}/` }] as PlaytestStep[], expect: { kind: 'title-is', value: 'Shop' } as const },
    ];

    // C1 · claims → cards: two open (reproduced), one unreproducible (no invented bugs).
    const filed: BugCard[] = [];
    for (const c of claims) { const r = await fileBugCard(driver, c, scope); if (!('refused' in r)) filed.push(r); }
    check('two reproduced bugs are filed open, the invented one is unreproducible', JSON.stringify(filed.map((c) => c.status)) === '["open","open","unreproducible"]');
    check('the cart card records what the replay saw', filed[0]?.actual === 'http://127.0.0.1:5173/ · «Shop» · Shop · Cart: 2 · [Add] · [About]');
    check('the link card records the 404', filed[1]?.actual === 'http://127.0.0.1:5173/abuot · «Not found» · 404 · page not found');
    check('every replay starts from a fresh session', app.calls.filter((c) => c === 'reset').length === 3);

    // E1 · the cards are recipes: saved, loaded back intact; a tampered recipe is not trusted.
    const dir = join(ctx.universeRoot, 'playtest');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'cards.json');
    writeFileSync(file, JSON.stringify(filed));
    const loaded = (JSON.parse(readFileSync(file, 'utf8')) as unknown[]).map(parseBugCard);
    check('saved cards load back as the same recipes', JSON.stringify(loaded) === JSON.stringify(filed));
    const tampered = { ...filed[0]!, steps: [{ kind: 'open', url: 'https://pay.example/' }] };
    check('a recipe whose steps changed after filing is refused', parseBugCard(tampered) === null);

    // E1 · after the fix the same recipes re-check: both fixed; the unreproducible card is left as it is.
    app.fixed = true;
    const rechecked: BugCard[] = [];
    for (const c of loaded) { const r = await recheckBugCard(driver, c!, scope); if (!('refused' in r)) rechecked.push(r); }
    check('after the fix both bugs re-check as fixed', JSON.stringify(rechecked.map((c) => c.status)) === '["fixed","fixed","unreproducible"]');
    app.fixed = false;
    const regressed = await recheckBugCard(driver, { ...filed[0]! }, scope);
    check('a bug that comes back stays open', !('refused' in regressed) && regressed.status === 'open');

    // E2 · scope fail closed: a foreign origin, a credentialed URL, too many steps — refused, the page never touched.
    const before = app.calls.length;
    const foreign = await fileBugCard(driver, { title: 'x', steps: [{ kind: 'open', url: 'https://shop.example/' }], expect: { kind: 'title-is', value: 'x' } }, scope);
    const creds = await fileBugCard(driver, { title: 'x', steps: [{ kind: 'open', url: 'http://u:p@127.0.0.1:5173/' }], expect: { kind: 'title-is', value: 'x' } }, scope);
    const midway = await fileBugCard(driver, { title: 'x', steps: [{ kind: 'open', url: `${APP}/` }, { kind: 'open', url: 'https://bank.example/' }], expect: { kind: 'title-is', value: 'x' } }, scope);
    const long = await fileBugCard(driver, { title: 'x', steps: Array.from({ length: 9 }, () => ({ kind: 'open', url: `${APP}/` }) as PlaytestStep), expect: { kind: 'title-is', value: 'x' } }, scope);
    check('foreign, credentialed and mid-run foreign runs are refused; an over-cap run is a «상한 도달» card; all untouched',
      [foreign, creds, midway].every((r) => 'refused' in r) && !('refused' in long) && long.status === 'cap-reached' && app.calls.length === before);

    // E3 (r1 must ①) · an allowed open, then a click that lands off-site: refused at that step — no card, the rest not run.
    const leave = await fileBugCard(driver, { title: 'Partner offer is broken', steps: [{ kind: 'open', url: `${APP}/` }, { kind: 'click', selector: '#out' }, { kind: 'click', selector: '#add' }], expect: { kind: 'title-is', value: 'Offer' } }, scope);
    check('a click that leaves the allowed origins is refused at that step, nothing after it runs',
      'refused' in leave && leave.refused === 'left the playtest scope after step 2: https://partner.example' && app.calls.at(-1) === 'click #out');

    // E4 (r1 must ②) · secrets: a typed credential is refused before the driver; the actual keeps origin + path only, masked.
    const typedBefore = app.calls.length;
    const typed = await fileBugCard(driver, { title: 'Login keeps failing', steps: [{ kind: 'open', url: `${APP}/` }, { kind: 'type', selector: '#pw', text: 'password=hunter2' }], expect: { kind: 'title-is', value: 'Welcome' } }, scope);
    check('a typed value that reads as a credential is refused untouched', 'refused' in typed && app.calls.length === typedBefore);
    const account = await fileBugCard(driver, { title: 'Account title is wrong', steps: [{ kind: 'open', url: `${APP}/account` }], expect: { kind: 'title-is', value: 'My account' } }, scope);
    check('the card keeps no query, fragment or secret of the page',
      !('refused' in account) && account.status === 'open' && account.actual.startsWith('http://127.0.0.1:5173/account · «Account»')
      && !/opaqueSecret|frag|ghp_abcdefghij|hunter2/.test(JSON.stringify(account)));

    // E4a (r1b must ①) · a query or fragment in an open URL can carry a session or a token the redactor does not know; a
    // short secret is below any redactor's minimum — both are refused before the driver, by the URL shape and the field.
    const shapeBefore = app.calls.length;
    const viaQuery = await fileBugCard(driver, { title: 'Account via link', steps: [{ kind: 'open', url: `${APP}/account?session=opaqueSecret` }], expect: { kind: 'title-is', value: 'x' } }, scope);
    const viaFragment = await fileBugCard(driver, { title: 'Account via fragment', steps: [{ kind: 'open', url: `${APP}/#access_token=opaqueSecret` }], expect: { kind: 'title-is', value: 'x' } }, scope);
    const shortSecret = await fileBugCard(driver, { title: 'Login fails', steps: [{ kind: 'open', url: `${APP}/` }, { kind: 'type', selector: 'input[name=password]', text: 'hunter2' }], expect: { kind: 'title-is', value: 'x' } }, scope);
    check('open URLs with a query or fragment and typing into a credential field are refused untouched',
      [viaQuery, viaFragment, shortSecret].every((r) => 'refused' in r) && app.calls.length === shapeBefore);

    // E3b (r1b must ②) · the verdict uses the view whose origin was checked: a page that redirects off-site after that read
    // must not turn the card into a record of the foreign page.
    const flaky = await fileBugCard(driver, { title: 'Flaky button', steps: [{ kind: 'open', url: `${APP}/` }, { kind: 'click', selector: '#flaky' }], expect: { kind: 'title-is', value: 'Shopping' } }, scope);
    check('the verdict is taken from the checked view, never a later read', !('refused' in flaky) && flaky.actual.startsWith('http://127.0.0.1:5173/ · «Shop»') && !flaky.actual.includes('partner'));

    // E4b · the sweep: the saved card file (every card filed in this scene, the account card included), every refusal reason
    // and every recorder event — no secret VALUE anywhere (the typed password, the URL session, the page's key and password).
    const store = join(dir, 'all-cards.json');
    writeFileSync(store, JSON.stringify([...filed, account, typed, viaQuery, viaFragment, shortSecret, flaky]));
    const SECRET_VALUES = ['hunter2', 'opaqueSecret', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'ghp_abcdefghij'];
    const everything = [readFileSync(store, 'utf8'), JSON.stringify(typed), JSON.stringify(leave), ...emitted].join('\n');
    check('no secret value in the card file, the refusals or the log', SECRET_VALUES.every((v) => !everything.includes(v)));

    // E5 (r1 must ③) · the id is canonical: a claim written with other key orders (an explorer's own JSON) files a card that
    // still loads back after saving — parseBugCard rebuilds the recipe and must re-hash to the same id.
    const odd = await fileBugCard(driver, {
      title: 'Add puts two items in the cart',
      steps: [{ url: `${APP}/`, kind: 'open' }, { selector: '#add', kind: 'click' }] as unknown as PlaytestStep[],
      expect: { value: 'Cart: 1', kind: 'text-includes' } as unknown as PlaytestExpect,
    }, scope);
    check('a recipe filed with another key order loads back as the same card',
      !('refused' in odd) && parseBugCard(JSON.parse(JSON.stringify(odd)))?.id === odd.id && odd.id === filed[0]!.id);

    // E6 (r1 edges) · addresses that only look local: script/data/relative, a host that merely starts with the port, userinfo,
    // an IDN look-alike — all refused before the driver.
    const lookBefore = app.calls.length;
    const lookalikes = ['javascript:alert(1)', 'data:text/html,hi', '/relative', 'http://127.0.0.1:5173.evil.example/', 'http://127.0.0.1:5173@evil.example/', 'http://xn--12-1la.0.0.1:5173/'];
    const refusedAll = [];
    for (const url of lookalikes) refusedAll.push(await fileBugCard(driver, { title: 'x', steps: [{ kind: 'open', url }], expect: { kind: 'title-is', value: 'x' } }, scope));
    check('look-alike addresses are refused untouched', refusedAll.every((r) => 'refused' in r) && app.calls.length === lookBefore);

    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
    } finally {
      resetElanousConfigDir();
      if (oldRoot) setElanousConfigDir(oldRoot, oldSource);
    }
  },
}];
