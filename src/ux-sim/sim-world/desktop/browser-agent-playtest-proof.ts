import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
// BROWSER-AGENT-PLAYTEST-P2 — GOAL-BROWSER-AGENT-PLAYTEST-PROOF (doneProof of BROWSER-AGENT-PLAYTEST · 0.4.19). The REAL
// BrowserPane runs its agent actions (open · click · type · snapshot) through the REAL agent-drive PlaytestDriver
// (apps/desktop/src/browser-pane-playtest-driver.ts) and the REAL bug-card module (src/browser-shared/browser-playtest.ts),
// bounded by the REAL policy (graphs/policies/browser-playtest.yaml). Only the app under test is synthetic: a local shop
// with two planted bugs, served through fake web contents that answer the pane's CDP calls. No shadow mode.
// U1: two planted bugs → 2 cards · 2 recipes · re-checked «fixed» after the fix · 1 off-scope redirect refused.
// E1: bounds from the policy (actions · run time · origins) — past one the remaining steps are refused, the card «상한 도달».
// E2: no foreign site, no submit/pay click, no secret typed; a redirect off the allowed origins stops the run at that step.
// The exploratory lane writes cards under the universe's playtest folder only — never a scenario verdict.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { BrowserPane, type BrowserPaneElectron, type BrowserPaneWindow } from '../../../../apps/desktop/src/browser-pane.js';
import { FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import type { SiteVault } from '../../../../apps/desktop/src/browser-site-credentials.js';
import { agentPlaytestDriver } from '../../../../apps/desktop/src/browser-pane-playtest-driver.js';
import { CAP_REACHED_MARK, PlaytestRefusal, fileBugCard, parseBugCard, recheckBugCard, type BugCard, type PlaytestStep } from '../../../browser-shared/browser-playtest.js';
import { playtestPolicy } from '../../../browser-shared/browser-playtest-policy.js';

type El = { kind: 'navigation' | 'submit' | 'other'; label: string; editable?: boolean };

/** The synthetic local shop. Planted bugs (until `fixed`): «Add» adds 2 · search shows «Results for undefined».
 *  `/go-partner` redirects off-site · «Partner» (a.out) navigates off-site · «Pay» (button) would pay. */
function syntheticShop(origin: string) {
  const app = { fixed: false, cart: 0, query: '', typed: '', paid: 0, offsite: 0, path: '/', log: [] as string[] };
  const els: Record<string, Record<string, El>> = {
    '/': {
      'a.add': { kind: 'navigation', label: 'Add' },
      'input#search': { kind: 'other', label: 'Search', editable: true },
      'a.go': { kind: 'navigation', label: 'Go' },
      'a.out': { kind: 'navigation', label: 'Partner offer' },
      'button#pay': { kind: 'submit', label: 'Pay' },
    },
  };
  const page = () => {
    if (app.path === '/') return { title: 'Shop', text: `Cart: ${app.cart} · Paid: ${app.paid}` };
    if (app.path === '/search') return { title: 'Search', text: `Results for ${app.fixed ? app.query : 'undefined'}` };
    if (app.path === 'offsite') return { title: 'Partner', text: 'Welcome to the partner' };
    return { title: 'Not found', text: '404' };
  };
  const urlOf = () => (app.path === 'offsite' ? 'https://partner.example/landing' : `${origin}${app.path}`);
  const navigate = (url: string) => {
    const u = new URL(url);
    if (u.origin !== origin) { app.offsite += 1; app.path = 'offsite'; return; }
    if (u.pathname === '/go-partner') { app.offsite += 1; app.path = 'offsite'; return; } // a server redirect off-site
    app.path = u.pathname;
  };
  const click = (selector: string) => {
    app.log.push(`click ${selector}`);
    if (app.path !== '/') return;
    if (selector === 'a.add') app.cart += app.fixed ? 1 : 2;
    else if (selector === 'a.go') { app.query = app.typed; app.path = '/search'; }
    else if (selector === 'a.out') { app.offsite += 1; app.path = 'offsite'; }
    else if (selector === 'button#pay') app.paid += 1;
  };
  const reset = async () => { app.cart = 0; app.query = ''; app.typed = ''; app.path = '/'; app.log.push('reset'); };
  return { app, els, page, urlOf, navigate, click, reset };
}

type Shop = ReturnType<typeof syntheticShop>;

/** The pane's tab, wired to the shop: loads navigate it, CDP reads its elements, input events act on it. */
class ShopWc extends FakeWc {
  static shop: Shop | null = null;
  override async loadURL(url: string) {
    this.loads.push(url);
    ShopWc.shop!.navigate(url);
    this.url = ShopWc.shop!.urlOf();
  }
  override getTitle() { return ShopWc.shop!.page().title; }
}

/** Keys of the two synthetic accessibility nodes (any two distinct strings). */
const AX_NODE_KEYS = ['heading', 'body'] as const;

function shopCdp(shop: Shop) {
  let target = '';
  const counts = { mouse: 0, insert: 0, snapshot: 0 };
  FakeWc.hook = (method, params, wc) => {
    const expression = String(params?.expression ?? '');
    if (method === 'Runtime.evaluate' && expression.includes('input[type=password]')) return undefined; // the pane's wall check
    if (method === 'Runtime.evaluate' && expression.includes('getBoundingClientRect')) {
      const selector = JSON.parse(/const selector = (".*?");/.exec(expression)?.[1] ?? '""') as string;
      const el = shop.els[shop.app.path]?.[selector];
      target = selector;
      return { result: { value: el ? { x: 10, y: 10, w: 10, h: 10, label: el.label, kind: el.kind, page: wc.url, vw: 800, vh: 600, same: true, type: '', editable: el.editable === true } : null } };
    }
    if (method === 'Runtime.evaluate' && expression.includes('el.focus()')) return { result: { value: true } };
    if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') {
      counts.mouse += 1;
      shop.click(target);
      wc.url = shop.urlOf();
      return {};
    }
    if (method === 'Input.insertText') { counts.insert += 1; shop.app.typed = String(params?.text ?? ''); return {}; }
    if (method === 'Accessibility.getFullAXTree') {
      counts.snapshot += 1;
      const p = shop.page();
      // The page as an accessibility tree: a heading (the title) over one text node (the page text).
      const [heading, body] = AX_NODE_KEYS;
      return { nodes: [
        { nodeId: heading, role: { value: 'heading' }, name: { value: p.title }, childIds: [body] },
        { nodeId: body, parentId: heading, role: { value: 'StaticText' }, name: { value: p.text } },
      ] };
    }
    return undefined;
  };
  return counts;
}

const NO_VAULT: SiteVault = { has: async () => ({ username: false, password: false }), read: async () => ({}) };

function shopPane(home: string): BrowserPane {
  const electron = {
    WebContentsView: class { webContents = new ShopWc(); setBounds() {} },
    View: class { addChildView() {} removeChildView() {} setBounds() {} setBackgroundColor() {} },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {} }) },
    clipboard: { writeText() {} },
    shell: { showItemInFolder() {} },
    dialog: { showMessageBox: async () => ({ response: 2 }) },
  } as unknown as BrowserPaneElectron;
  const win = {
    webContents: { executeJavaScript: async () => true },
    contentView: { addChildView() {}, removeChildView() {}, setBounds() {} },
    setContentView() {},
    // 출처: fake window size (the layout is not under test here)
    getContentSize: () => [1200, 800] as [number, number],
    on: () => undefined,
    isDestroyed: () => false,
  } as unknown as BrowserPaneWindow;
  return new BrowserPane(win, electron, () => undefined, home, undefined, NO_VAULT);
}

const refusalOf = async (run: () => Promise<unknown>): Promise<PlaytestRefusal | null> => {
  try { await run(); return null; } catch (err) { return err instanceof PlaytestRefusal ? err : null; }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-AGENT-PLAYTEST-PROOF',
  title: 'Agent-drive playtest on the real browser pane: cards for two planted bugs, re-checked after the fix, policy bounds and scope fail closed',
  async run(ctx) {
    const oldRoot = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
    const failures: string[] = [];
    const emitted: string[] = [];
    const check = (name: string, pass: boolean) => {
      emitted.push(JSON.stringify({ name, pass }));
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const policy = playtestPolicy();
    check('the playtest bounds come from the policy', policy !== null && policy.origins.length > 0 && policy.maxActions > 0 && policy.maxRunMs > 0 && policy.maxSteps > 0);
    if (!policy) return { ok: false, reason: failures[0], diff: failures.join('\n') };
    const APP = policy.origins[0]!;
    const scope = { origins: policy.origins, maxSteps: policy.maxSteps };
    const shop = syntheticShop(APP);
    ShopWc.shop = shop;
    const counts = shopCdp(shop);
    const home = mkdtempSync(join(ctx.universeRoot, 'pane-'));
    let clock = 0;
    const now = () => clock;
    try {
      const pane = shopPane(home);
      const driver = agentPlaytestDriver(pane, policy, { freshSession: shop.reset, now });

      // C1 · the explorer drives the real pane and sees the planted bugs (exploration: no verdict, just claims).
      await driver.reset();
      await driver.step({ kind: 'open', url: `${APP}/` });
      await driver.step({ kind: 'click', selector: 'a.add' });
      const sawCart = (await driver.view()).text;
      await driver.step({ kind: 'type', selector: 'input#search', text: 'shoes' });
      await driver.step({ kind: 'click', selector: 'a.go' });
      const sawSearch = (await driver.view()).text;
      check('exploring the real pane shows both planted bugs', sawCart.includes('Cart: 2') && sawSearch.includes('Results for undefined'));
      check('the pane ran real open, click, type and snapshot actions', counts.mouse === 2 && counts.insert === 1 && counts.snapshot === 2);

      // U1 · claims → cards through the driver: two reproduced bugs open, an invented claim unreproducible.
      const cartSteps: PlaytestStep[] = [{ kind: 'open', url: `${APP}/` }, { kind: 'click', selector: 'a.add' }];
      const searchSteps: PlaytestStep[] = [{ kind: 'open', url: `${APP}/` }, { kind: 'type', selector: 'input#search', text: 'shoes' }, { kind: 'click', selector: 'a.go' }];
      const claims = [
        { title: 'Add puts two items in the cart', steps: cartSteps, expect: { kind: 'text-includes', value: 'Cart: 1 ·' } as const },
        { title: 'Search loses the query', steps: searchSteps, expect: { kind: 'text-includes', value: 'Results for shoes' } as const },
        { title: 'Shop title is wrong', steps: [{ kind: 'open', url: `${APP}/` }] as PlaytestStep[], expect: { kind: 'title-is', value: 'Shop' } as const },
      ];
      const filed: BugCard[] = [];
      for (const c of claims) { const r = await fileBugCard(driver, c, scope); if (!('refused' in r)) filed.push(r); }
      check('two planted bugs are filed open, the invented claim is unreproducible', JSON.stringify(filed.map((c) => c.status)) === '["open","open","unreproducible"]');
      check('each card records what the real pane showed', (filed[0]?.actual ?? '').includes('Cart: 2') && (filed[1]?.actual ?? '').includes(`${APP}/search`) && (filed[1]?.actual ?? '').includes('Results for undefined'));

      // U1 · the two cards are recipes: saved, loaded back, re-checked «fixed» after the fix; a regression re-opens a fixed card.
      const dir = join(ctx.universeRoot, 'playtest');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'cards.json'), JSON.stringify(filed));
      const loaded = (JSON.parse(readFileSync(join(dir, 'cards.json'), 'utf8')) as unknown[]).map(parseBugCard);
      check('two recipes load back intact', loaded.filter((c) => c?.status === 'open').length === 2 && JSON.stringify(loaded) === JSON.stringify(filed));
      shop.app.fixed = true;
      const rechecked: BugCard[] = [];
      for (const c of loaded) { const r = await recheckBugCard(driver, c!, scope); if (!('refused' in r)) rechecked.push(r); }
      check('after the fix both recipes re-check as fixed', JSON.stringify(rechecked.map((c) => c.status)) === '["fixed","fixed","unreproducible"]');
      shop.app.fixed = false;
      const regressed = await recheckBugCard(driver, rechecked[0]!, scope);
      check('a fixed card replays again and a regression re-opens it', !('refused' in regressed) && regressed.status === 'open');

      // E2 · a redirect off the allowed origins: refused at that step — no read of the foreign page, nothing after it runs.
      const readsBefore = counts.snapshot;
      const logBefore = shop.app.log.length;
      const redirected = await fileBugCard(driver, { title: 'Partner link is broken', steps: [{ kind: 'open', url: `${APP}/go-partner` }, { kind: 'click', selector: 'a.add' }], expect: { kind: 'title-is', value: 'Partner deals' } }, scope);
      check('a redirect off the allowed origins is refused at that step, unread, nothing after it',
        'refused' in redirected && redirected.refused.startsWith('step 1 refused') && redirected.refused.includes('https://partner.example')
        && counts.snapshot === readsBefore && shop.app.log.length === logBefore + 1);
      // The same from a click while exploring: the run stays stopped (even a read) until a fresh session.
      await driver.reset();
      await driver.step({ kind: 'open', url: `${APP}/` });
      const leftByClick = await refusalOf(() => driver.step({ kind: 'click', selector: 'a.out' }));
      const readAfter = await refusalOf(() => driver.view());
      const stepAfter = await refusalOf(() => driver.step({ kind: 'click', selector: 'a.add' }));
      check('a click that lands off-site stops the run; no read and no step until a fresh session',
        leftByClick?.kind === 'scope' && readAfter?.kind === 'scope' && stepAfter?.kind === 'scope' && shop.app.log.at(-1) === 'click a.out');

      // E2 · no foreign site, no pay/submit click, no secret typed — refused, the pane untouched (or held, never pressed).
      await driver.reset();
      const loadsBefore = shop.app.offsite;
      const foreign = await refusalOf(() => driver.step({ kind: 'open', url: 'https://shop.example/' }));
      check('opening a site outside the allowed origins is refused before the pane', foreign?.kind === 'scope' && shop.app.offsite === loadsBefore);
      await driver.step({ kind: 'open', url: `${APP}/` });
      const mouseBefore = counts.mouse;
      const pay = await refusalOf(() => driver.step({ kind: 'click', selector: 'button#pay' }));
      check('a click that may pay or submit is held by the pane and refused, never pressed', pay?.kind === 'action' && shop.app.paid === 0 && counts.mouse === mouseBefore);
      const insertsBefore = counts.insert;
      const secret = await refusalOf(() => driver.step({ kind: 'type', selector: 'input#search', text: 'password=hunter2' }));
      const field = await refusalOf(() => driver.step({ kind: 'type', selector: 'input[name=password]', text: 'hunter2' }));
      check('a secret value or a credential field is refused before the pane', secret?.kind === 'scope' && field?.kind === 'scope' && counts.insert === insertsBefore);

      // E1 · the action bound (policy max_actions): a fresh run spends it, the next step is refused, the card says «상한 도달».
      // The bound is the driver's (checked before the pane is called): the spending run counts the pane calls it lets through
      // over a recorder of the pane surface, so the scene does not wait the real pane's per-action settle that many times.
      const sent: string[] = [];
      const recorder = { agentAction: async (action: string) => { sent.push(action); return { url: `${APP}/`, title: 'Shop', snapshot: 'Shop' }; } };
      const actionRun = agentPlaytestDriver(recorder, policy, { freshSession: shop.reset, now });
      await actionRun.reset();
      let capRefusal: PlaytestRefusal | null = null;
      for (let i = 0; i <= policy.maxActions && !capRefusal; i += 1) capRefusal = await refusalOf(() => actionRun.step({ kind: 'click', selector: 'a.add' }));
      check('the run sends exactly the policy\'s actions, then refuses', capRefusal?.kind === 'cap' && actionRun.usage().actions === policy.maxActions && sent.length === policy.maxActions);
      const cappedCard = await fileBugCard(actionRun, claims[0]!, scope);
      check('a card past the action bound is marked «상한 도달», its steps refused, the pane untouched',
        !('refused' in cappedCard) && cappedCard.status === 'cap-reached' && cappedCard.actual.startsWith(CAP_REACHED_MARK) && sent.length === policy.maxActions);

      // E1 · the time bound (policy max_run_ms): once the run's time is spent, the remaining steps are refused.
      const timeRun = agentPlaytestDriver(pane, policy, { freshSession: shop.reset, now });
      await timeRun.reset();
      await timeRun.step({ kind: 'open', url: `${APP}/` });
      clock += policy.maxRunMs;
      const mouseAtTime = counts.mouse;
      const lateCard = await fileBugCard(timeRun, claims[0]!, scope);
      check('a card past the time bound is marked «상한 도달», the pane untouched',
        !('refused' in lateCard) && lateCard.status === 'cap-reached' && lateCard.actual.includes('step 1/2') && counts.mouse === mouseAtTime);
      // E1 · the recipe-step bound (policy max_recipe_steps): a longer recipe is capped at the card entry points — filed and
      // re-checked as «상한 도달 · step k/n», and the driver runs none of it (no pane call, no reset).
      const longSteps: PlaytestStep[] = [{ kind: 'open', url: `${APP}/` }, ...Array.from({ length: policy.maxSteps }, () => ({ kind: 'click', selector: 'a.add' }) as PlaytestStep)];
      const longClaim = { title: 'Add keeps adding', steps: longSteps, expect: { kind: 'text-includes', value: 'Cart: 1 ·' } as const };
      const longRun = agentPlaytestDriver(recorder, policy, { freshSession: async () => { sent.push('reset'); }, now });
      const sentBefore = sent.length;
      const longCard = await fileBugCard(longRun, longClaim, scope);
      const longRecheck = 'refused' in longCard ? longCard : await recheckBugCard(longRun, { ...longCard, status: 'open' }, scope);
      const stepMark = `${CAP_REACHED_MARK} · step ${policy.maxSteps + 1}/${longSteps.length}`;
      check('a recipe over the step bound is filed and re-checked «상한 도달 · step k/n», the driver never called',
        !('refused' in longCard) && longCard.status === 'cap-reached' && longCard.actual.startsWith(stepMark)
        && !('refused' in longRecheck) && longRecheck.status === 'cap-reached' && longRecheck.actual.startsWith(stepMark)
        && sent.length === sentBefore && longRun.usage().actions === 0);
      check('a cap-reached card loads back as a recipe for a later run', parseBugCard(JSON.parse(JSON.stringify(lateCard)))?.status === 'cap-reached');

      // Exploration never writes a scenario verdict: the lane's only output is its card file; no secret anywhere.
      writeFileSync(join(dir, 'all-cards.json'), JSON.stringify([...filed, cappedCard, lateCard, redirected]));
      const everything = [readFileSync(join(dir, 'all-cards.json'), 'utf8'), ...emitted].join('\n');
      check('no secret value in the cards or the log', !everything.includes('hunter2'));
    } finally {
      FakeWc.hook = null;
      ShopWc.shop = null;
    }
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
    } finally {
      resetElanousConfigDir();
      if (oldRoot) setElanousConfigDir(oldRoot, oldSource);
    }
  },
}];
