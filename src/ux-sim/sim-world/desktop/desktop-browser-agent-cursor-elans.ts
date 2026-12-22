// ELANOUS-BROWSER-AGENT-CURSOR · Elan scenes — the real desktop BrowserPane (spaces rig) over a JSDOM page. Only the page
// and the CDP boundary are fake; the cursor overlay script runs in the page as it would in the isolated world.
// Done-when: each Elan gets its own marker colour (stable · distinct while two drive at once) · the marker goes after the
// step's receipt (a stop marker stays for the decision) · the person taking the mouse takes the marker down and the agent
// yields · two Elans on one tab leave one marker, the later Elan's · a narrow or zoomed window keeps the marker on target
// and the bubble inside the window.
import { dirname } from 'node:path';
import { JSDOM } from 'jsdom';
import { watchedStepCards } from '../../../../apps/desktop/src/browser-consent-watch.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import desktopPolicy from '../../../../graphs/policies/desktop-browser.yaml';
import { cursorColorFor, memberColorBook } from '../../../browser-shared/browser-cursor-members.js';
import { browserCursor } from '../../../browser-shared/browser-agent-cursor.js';
import { browserSpacesRig } from './desktop-browser-spaces-handoff.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const cursorPolicy = desktopPolicy.spaces.cursor;
type Pane = ReturnType<typeof browserSpacesRig>['pane'];
type BridgePane = Pane & { startBridge(): Promise<void>; stopBridge(): void; bridge: { stop(): void } | null };

interface Page {
  pane: Pane;
  window: JSDOM['window'];
  document: Document;
  mouse: Array<Record<string, unknown>>;
  /** The overlay host elements currently on the page. */
  hosts(): number;
  marker(): HTMLElement | null;
  bubble(): HTMLElement | null;
  receipts(): Array<Record<string, unknown>>;
  /** Run one agent action through the same path the bridge uses (action → receipt → marker settles). */
  act(action: 'click' | 'type' | 'scroll', args: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Runs once while the next marker is being drawn (the person acting mid-preview). */
  duringDraw: { next?: () => void };
  close(): void;
}

async function page(ctx: SimWorldScenarioContext, html: string, boxes: Record<string, [number, number]>, view = { width: 1024, height: 768 }): Promise<Page> {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://example.test/' });
  const { window } = dom;
  const { document } = window;
  Object.defineProperty(window, 'innerWidth', { value: view.width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: view.height, configurable: true });
  for (const [selector, [x, y]] of Object.entries(boxes)) {
    const node = document.querySelector(selector)!;
    node.getBoundingClientRect = () => new window.DOMRect(x, y, 20, 20);
    node.scrollIntoView = () => {};
  }
  let shadow: ShadowRoot | undefined;
  const attach = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) {
    shadow = attach.call(this, options);
    // Bubble placement reads its box: a bubble sticking out past the window's right edge must flip to the left.
    return shadow;
  };
  window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.parentElement && shadow && this.getRootNode() === shadow && this.parentElement === shadow.firstElementChild) {
      const left = parseFloat(this.parentElement.style.left) + (this.style.insetInlineStart === 'auto' ? -200 : 10);
      const top = parseFloat(this.parentElement.style.top) + 10;
      return new window.DOMRect(left, top, 200, 20);
    }
    return new window.DOMRect(0, 0, 0, 0);
  } as never;
  const { pane, views } = browserSpacesRig(ctx.universeRoot);
  pane.show(false);
  await pane.agentAction('open', { url: 'https://example.test/' });
  const agent = views[2]!;
  const fallback = agent.debugger.sendCommand;
  const mouse: Array<Record<string, unknown>> = [];
  const duringDraw: { next?: () => void } = {};
  agent.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
    if (method === 'Input.dispatchMouseEvent') { mouse.push(params ?? {}); return {}; }
    if (method === 'Input.insertText' || method === 'Input.dispatchKeyEvent') return {};
    const expression = String(params?.expression);
    if (method !== 'Runtime.evaluate' || expression.includes('input[type=password]')) return fallback(method, params);
    const value = window.eval(expression);
    if (expression.includes('attachShadow') && duringDraw.next) { const change = duringDraw.next; duringDraw.next = undefined; change(); }
    return { result: { value } };
  };
  const internal = pane as unknown as { world: { recordAgentAction: (...a: unknown[]) => void } };
  const receipts: Array<Record<string, unknown>> = [];
  const record = internal.world.recordAgentAction.bind(internal.world);
  internal.world.recordAgentAction = (action: unknown, args: unknown, out: unknown, ms: unknown) => {
    receipts.push({ action, out });
    record(action, args, out, ms);
  };
  const hosts = () => [...document.documentElement.children].filter((n) => n.getAttribute('aria-hidden') === 'true' && n.isConnected).length;
  const marker = () => (shadow?.host.isConnected ? (shadow.firstElementChild as HTMLElement | null) : null);
  return {
    pane, window, document, mouse, hosts, marker, duringDraw,
    bubble: () => (marker()?.firstElementChild as HTMLElement | null) ?? null,
    receipts: () => receipts,
    act: (action, args) => (pane as unknown as { bridgeStep(a: string, b: Record<string, unknown>): Promise<Record<string, unknown>> }).bridgeStep(action, args),
    close: () => { pane.hide(); window.close(); },
  };
}

function scene(id: string, title: string, body: (ctx: SimWorldScenarioContext, check: (name: string, actual: unknown, expected: unknown) => void) => Promise<void>): SimWorldScenario {
  return {
    id,
    title,
    async run(ctx): Promise<SimWorldScenarioOutcome> {
      const failures: string[] = [];
      const check = (name: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      };
      await body(ctx, check);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    },
  };
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const LINKS = '<a id="a" href="/a">Quotes</a><a id="b" href="/b">Prices</a><button id="pay">Pay now</button>';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('DESKTOP-BROWSER-AGENT-CURSOR-ELAN-COLORS', 'Each Elan draws its marker in its own colour', async (ctx, check) => {
    const book = memberColorBook();
    const scout = book('elan:quote-scout');
    const writer = book('elan:quote-writer');
    check('two Elans get two different colours', scout !== writer, true);
    check('the same Elan keeps its colour', book('elan:quote-scout'), scout);
    check('a fixed member colour stays fixed', book('UX'), cursorPolicy.member_colors.UX);
    check('no member → the default marker colour', book(undefined), cursorPolicy.color);
    const many = Array.from({ length: cursorPolicy.member_palette.length + 3 }, (_, i) => book(`elan:${i}`));
    check('palette colours are handed out once before any repeats', new Set(many.slice(0, cursorPolicy.member_palette.length - 2)).size, cursorPolicy.member_palette.length - 2);
    check('past the palette every Elan still gets a palette colour', many.every((c) => cursorPolicy.member_palette.includes(c)), true);
    const p = await page(ctx, LINKS, { '#a': [40, 60], '#b': [200, 60] });
    try {
      await p.pane.agentAction('click', { selector: '#a', cursorMember: 'elan:scene-red' });
      const first = p.marker()?.style.background;
      await p.pane.agentAction('click', { selector: '#b', cursorMember: 'elan:scene-blue' });
      const second = p.marker()?.style.background;
      check('on the page the two Elans show different marker colours', [Boolean(first), Boolean(second), first !== second], [true, true, true]);
    } finally { p.close(); }
  }),

  scene('DESKTOP-BROWSER-AGENT-CURSOR-CLEARS-AFTER-RECEIPT', 'The marker goes after the step receipt; a stop marker waits', async (ctx, check) => {
    const p = await page(ctx, LINKS, { '#a': [40, 60], '#pay': [300, 300] });
    try {
      const out = await p.act('click', { selector: '#a' });
      check('the step ran and its receipt was written with the marker shown', [out.clicked, p.receipts().at(-1)?.action, p.hosts()], ['#a', 'click', 1]);
      await wait(cursorPolicy.clear_after_receipt_ms + 100);
      check('the marker is gone shortly after the receipt (well before the dwell)', p.hosts(), 0);
      check('clear-after-receipt is shorter than the dwell', cursorPolicy.clear_after_receipt_ms < cursorPolicy.dwell_ms, true);
      const paused = await p.act('click', { selector: '#pay' });
      await wait(cursorPolicy.clear_after_receipt_ms + 100);
      check('an irreversible step keeps its stop marker for the decision', [Boolean(paused.confirmation), p.hosts(), p.marker()?.firstChild?.textContent], [true, 1, 'Ⅱ']);
      const before = p.mouse.length;
      const next = await p.act('click', { selector: '#a' });
      check('the next step replaces the stop marker', [next.clicked, p.hosts(), p.marker()?.firstChild?.textContent, p.mouse.length > before], ['#a', 1, '↖', true]);
    } finally { p.close(); }
  }),

  scene('DESKTOP-BROWSER-AGENT-CURSOR-PERSON-TAKES-OVER', 'The person taking the mouse takes the marker down and the agent yields', async (ctx, check) => {
    const p = await page(ctx, LINKS, { '#a': [40, 60], '#pay': [300, 300] });
    try {
      await p.act('click', { selector: '#pay' });
      check('a stop marker is waiting', p.hosts(), 1);
      (p.pane as unknown as { onToolbar(c: { cmd: string }): void }).onToolbar({ cmd: 'takeover' });
      await wait(10);
      check('the person took over → the marker is gone at once', p.hosts(), 0);
      const before = p.mouse.length;
      const refused = await p.act('click', { selector: '#a' }).then(() => 'ran', (err: { code?: string }) => err.code ?? 'error');
      check('the agent yields: no input, no new marker', [refused !== 'ran', p.mouse.length, p.hosts()], [true, before, 0]);
    } finally { p.close(); }
    // The person acts in the agent's tab (Reload) while the agent drives → that is a takeover too.
    const q = await page(ctx, LINKS, { '#a': [40, 60], '#pay': [300, 300] });
    try {
      await q.act('click', { selector: '#pay' });
      (q.pane as unknown as { onToolbar(c: { cmd: string }): void }).onToolbar({ cmd: 'reload' });
      await wait(10);
      check('acting in the agent tab takes the marker down too', q.hosts(), 0);
    } finally { q.close(); }
    // The person takes over WHILE the marker is being drawn: the late drawing must not survive.
    const r = await page(ctx, LINKS, { '#a': [40, 60] });
    try {
      r.duringDraw.next = () => (r.pane as unknown as { onToolbar(c: { cmd: string }): void }).onToolbar({ cmd: 'takeover' });
      const before = r.mouse.length;
      const raced = await r.act('click', { selector: '#a' }).then(() => 'ran', (err: { code?: string }) => err.code ?? 'error');
      await wait(10);
      check('a takeover during drawing leaves no marker and no input', [raced !== 'ran', r.hosts(), r.mouse.length], [true, 0, before]);
    } finally { r.close(); }
  }),

  scene('DESKTOP-BROWSER-AGENT-CURSOR-STOP-DECIDED', 'Approving or declining a stop card takes its stop marker down; others stay', async (ctx, check) => {
    const p = await page(ctx, LINKS, { '#a': [40, 60], '#pay': [300, 300] });
    // The real decision entry point: the world drawer's «decide» call (side panel · app buttons go through it).
    const decide = (cardId: unknown, answer: 'approve' | 'decline') =>
      (p.pane as unknown as { world: { op(c: Record<string, unknown>): Promise<unknown> } }).world.op({ op: 'decide', cardId, answer });
    const cardOf = (out: Record<string, unknown>) => (out.confirmation as { cardId?: unknown } | undefined)?.cardId;
    try {
      const first = await p.act('click', { selector: '#pay' });
      check('stop marker waiting with its card', [p.hosts(), p.marker()?.firstChild?.textContent, typeof cardOf(first)], [1, 'Ⅱ', 'string']);
      await decide(cardOf(first), 'approve');
      await wait(10);
      check('approve → the stop marker is gone', p.hosts(), 0);
      const second = await p.act('click', { selector: '#pay' });
      await decide(cardOf(second), 'decline');
      await wait(10);
      check('decline → the stop marker is gone', p.hosts(), 0);
      const third = await p.act('click', { selector: '#pay' });
      const fourth = await p.act('click', { selector: '#pay' });
      await decide(cardOf(third), 'approve');
      await wait(10);
      check('deciding an older card leaves the newer stop marker', [p.hosts(), p.marker()?.firstChild?.textContent], [1, 'Ⅱ']);
      await decide(cardOf(fourth), 'decline');
      await wait(10);
      check('…which goes with its own decision', p.hosts(), 0);
      await p.act('click', { selector: '#pay' });
      await p.pane.agentAction('click', { selector: '#a' });
      check('a newer step replaced the stop marker', p.marker()?.firstChild?.textContent, '↖');
    } finally { p.close(); }
  }),

  // VIEW-BROWSER-AGENT-TAB A3 — only the drawer's «decide» used to take a stop marker down. A card answered by another
  // process (`eln work browser decide` · the companion · a phone: same ledger, another StepLedger) or one that expired left
  // the marker on the page forever. Now the pane watches each waiting card and settles it through the drawer's own path.
  scene('DESKTOP-BROWSER-AGENT-CURSOR-STOP-DECIDED-ELSEWHERE', 'A stop card answered outside the drawer, or expired, takes its marker down; once', async (ctx, check) => {
    const p = await page(ctx, LINKS, { '#a': [40, 60], '#pay': [300, 300] });
    const world = (p.pane as unknown as { world: { bridge: { ledger: StepLedger }; op(c: Record<string, unknown>): Promise<unknown> } }).world;
    const mine = world.bridge.ledger;
    const policy = parseWorldPolicy();
    // Another process on the same config dir (the CLI · the companion hub): its own StepLedger, never this pane's object.
    const other = new StepLedger(dirname(mine.dir), policy);
    const cardOf = (out: Record<string, unknown>) => String((out.confirmation as { cardId?: unknown } | undefined)?.cardId);
    const until = async (done: () => boolean) => { for (let i = 0; i < 80 && !done(); i++) await wait(50); };
    try {
      check('the outside ledger is the same file', other.dir, mine.dir);

      // C1 · answered by the CLI → the marker goes without any drawer call; the watch ends.
      const first = await p.act('click', { selector: '#pay' });
      check('a stop marker waits for its card, watched', [p.hosts(), p.marker()?.firstChild?.textContent, watchedStepCards(p.pane as never)], [1, 'Ⅱ', 1]);
      check('the CLI answers the card', other.answerCard(cardOf(first), 'approve', 'cli').ok, true);
      await until(() => p.hosts() === 0);
      check('approve elsewhere → the stop marker is gone and nothing is watched', [p.hosts(), watchedStepCards(p.pane as never)], [0, 0]);

      // E1 · nobody answers; the card runs past its time. Expiry is computed on read — the file never changes, so no watch
      // event says so: the pane's ledger clock moves past the card's TTL and only the poll can see it.
      const second = await p.act('click', { selector: '#pay' });
      const clock = mine as unknown as { now: () => Date };
      const realNow = clock.now;
      clock.now = () => new Date(Date.now() + policy.consent.cardTtlMs + 60_000);
      try {
        check('the card now reads as expired', mine.card(cardOf(second))?.status, 'expired');
        await until(() => p.hosts() === 0);
        check('expiry → the stop marker is gone and nothing is watched', [p.hosts(), watchedStepCards(p.pane as never)], [0, 0]);
      } finally { clock.now = realNow; }

      // E2 · two waiting cards; the OLDER one is declined from a phone → the newer step's marker stays, still watched.
      const third = await p.act('click', { selector: '#pay' });
      const fourth = await p.act('click', { selector: '#pay' });
      check('two cards watched', watchedStepCards(p.pane as never), 2);
      check('a phone declines the older card', other.answerCard(cardOf(third), 'decline', 'phone').ok, true);
      await until(() => watchedStepCards(p.pane as never) === 1);
      await wait(100);
      check('the newer stop marker stays, its card still watched', [p.hosts(), p.marker()?.firstChild?.textContent, watchedStepCards(p.pane as never)], [1, 'Ⅱ', 1]);

      // E3 · the drawer answers first, the CLI is late → one settlement: the late answer is refused, nothing is left over.
      await world.op({ op: 'decide', cardId: cardOf(fourth), answer: 'approve' });
      check('the drawer took it down at once and ended the watch', [p.hosts(), watchedStepCards(p.pane as never)], [0, 0]);
      check('the late CLI answer is refused by the ledger', other.answerCard(cardOf(fourth), 'decline', 'cli').ok, false);
      await p.pane.agentAction('click', { selector: '#a' });
      await wait(100);
      check('a later plain step draws its own marker undisturbed', p.marker()?.firstChild?.textContent, '↖');

      // E4 (#47511 r1 must ①) · the window closes while a card waits: its watch stops at once; a later outside answer
      // reaches nothing of the closed window.
      const fifth = await p.act('click', { selector: '#pay' });
      check('a waiting card is watched before the close', watchedStepCards(p.pane as never), 1);
      (p.pane as unknown as { disposeTabs(): void }).disposeTabs();
      check('closing the window stops every card watch', watchedStepCards(p.pane as never), 0);
      const markersAtClose = p.hosts();
      check('the CLI answers after the close', other.answerCard(cardOf(fifth), 'approve', 'cli').ok, true);
      await wait(policy.consent.watchPollMs + 300);
      check('nothing settles through the closed window', [watchedStepCards(p.pane as never), p.hosts()], [0, markersAtClose]);
    } finally { p.close(); }
  }),

  scene('DESKTOP-BROWSER-AGENT-CURSOR-TWO-ELANS-ONE-TAB', 'Two Elans on one tab leave one marker — the later Elan\'s', async (ctx, check) => {
    const p = await page(ctx, LINKS, { '#a': [40, 60], '#b': [200, 60] });
    try {
      const book = memberColorBook();
      const [first, second] = await Promise.all([
        p.pane.agentAction('click', { selector: '#a', cursorMember: 'elan:alpha' }),
        p.pane.agentAction('click', { selector: '#b', cursorMember: 'elan:beta' }),
      ]);
      check('both steps still ran', [first.clicked, second.clicked], ['#a', '#b']);
      const bubble = p.bubble()?.textContent ?? '';
      const colour = p.marker()?.style.background ?? '';
      const which = bubble === 'click · Quotes' ? 'elan:alpha' : bubble === 'click · Prices' ? 'elan:beta' : '';
      ctx.recorder.event('desktop.overlap', { bubble, colour });
      check('exactly one whole marker stays — the later Elan\'s (beta started second)', [p.hosts(), which], [1, 'elan:beta']);
      check('…and that Elan\'s colour', colour !== '' && colour === p.window.eval(`(() => { const d = document.createElement('div'); d.style.background = ${JSON.stringify(cursorColorFor(which))}; return d.style.background; })()`), true);
      check('distinct colours for the two Elans', cursorColorFor('elan:alpha') !== cursorColorFor('elan:beta'), true);
      void book;
    } finally { p.close(); }
  }),

  scene('DESKTOP-BROWSER-AGENT-CURSOR-STALE-DRAW', 'An older step\'s late drawing never replaces or removes a newer step\'s marker', async (_ctx, check) => {
    const dom = new JSDOM('<p>page</p>', { runScripts: 'outside-only', url: 'https://example.test/' });
    const { window } = dom;
    let shadow: ShadowRoot | undefined;
    const attach = window.Element.prototype.attachShadow;
    window.Element.prototype.attachShadow = function (o) { shadow = attach.call(this, o); return shadow; };
    window.HTMLElement.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 10, 10);
    // The first drawing is held at the CDP boundary until the second one has landed (a slow round trip).
    let release: (() => void) | undefined;
    let held = true;
    const cdp = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      const expression = String(params?.expression);
      if (held && expression.includes('attachShadow')) { held = false; await new Promise<void>((r) => { release = r; }); }
      return { result: { value: window.eval(expression) } };
    };
    const cursor = browserCursor(cdp);
    const older = cursor.show('click', { x: 10, y: 10, label: 'Older' }, false, 'elan:older');
    await wait(0);
    const newer = await cursor.show('click', { x: 50, y: 50, label: 'Newer' }, false, 'elan:newer');
    release?.();
    const olderToken = await older;
    const hosts = [...window.document.documentElement.children].filter((n) => n.getAttribute('aria-hidden') === 'true').length;
    const bubble = (shadow?.host.isConnected ? shadow.firstElementChild?.firstElementChild?.textContent : null) ?? null;
    check('the newer marker stays; the late older drawing is refused', [typeof newer, olderToken, hosts, bubble], ['number', false, 1, 'click · Newer']);
    await cursor.hide(typeof newer === 'number' ? newer - 1 : 0);
    check('an older token cannot take the newer marker down', shadow?.host.isConnected, true);
    window.close();
  }),

  scene('DESKTOP-BROWSER-AGENT-CURSOR-NARROW-ZOOM', 'A narrow or zoomed window keeps the marker on target and the bubble inside', async (ctx, check) => {
    const narrow = await page(ctx, LINKS, { '#a': [300, 60] }, { width: 360, height: 640 });
    try {
      await narrow.pane.agentAction('click', { selector: '#a' });
      const m = narrow.marker();
      check('marker on target centre', [parseFloat(m?.style.left ?? 'NaN'), parseFloat(m?.style.top ?? 'NaN')], [310, 70]);
      check('the bubble flips to the left inside a narrow window', narrow.bubble()?.style.insetInlineEnd, '100%');
      check('the mouse lands where the marker is', [narrow.mouse.at(-1)?.x, narrow.mouse.at(-1)?.y], [310, 70]);
    } finally { narrow.close(); }
    // Zoom (limit: JSDOM has no zoom — this is the CSS layout a 150 % page reports): Chromium gives getBoundingClientRect in
    // CSS pixels at any zoom and Input.dispatchMouseEvent takes CSS pixels, so marker and click share one coordinate space.
    const zoomed = await page(ctx, LINKS, { '#b': [420, 210] }, { width: 683, height: 512 });
    try {
      await zoomed.pane.agentAction('click', { selector: '#b' });
      const m = zoomed.marker();
      check('zoomed: marker and click agree', [parseFloat(m?.style.left ?? 'NaN'), zoomed.mouse.at(-1)?.x, parseFloat(m?.style.top ?? 'NaN'), zoomed.mouse.at(-1)?.y], [430, 430, 220, 220]);
      check('zoomed: bubble stays to the right when it fits', zoomed.bubble()?.style.insetInlineEnd ?? '', '');
    } finally { zoomed.close(); }
  }),
];

export { page as cursorPage };
