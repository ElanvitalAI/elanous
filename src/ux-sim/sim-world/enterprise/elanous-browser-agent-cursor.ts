// ELANOUS-BROWSER-AGENT-CURSOR — Browser agent cursor (#42948) draws per-Elan markers, clears after step receipt, holds stop markers for decision, and yields on takeover.
// Drives the real BrowserPane (spaces rig), memberColorBook, and browserCursor over JSDOM + a fake CDP boundary in ctx.universeRoot,
// checking every #42948 done-when line against independent literals.
import { JSDOM } from 'jsdom';
import { browserCursor } from '../../../browser-shared/browser-agent-cursor.js';
import { cursorColorFor, memberColorBook } from '../../../browser-shared/browser-cursor-members.js';
import { browserSpacesRig } from '../desktop/desktop-browser-spaces-handoff.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const LINKS = '<a id="a" href="/a">Quotes</a><a id="b" href="/b">Prices</a><button id="pay">Pay now</button>';

const EXPECTED_DEFAULT_COLOR = '#f2c744';
const EXPECTED_FIXED_UX = '#7dd3fc';
const EXPECTED_FIXED_TC = '#c4b5fd';
const EXPECTED_PALETTE = ['#86efac', '#fda4af', '#fdba74', '#a5b4fc', '#5eead4', '#f0abfc', '#bef264', '#fcd34d'];

interface CursorPage {
  pane: ReturnType<typeof browserSpacesRig>['pane'];
  window: JSDOM['window'];
  mouse: Array<Record<string, unknown>>;
  hosts(): number;
  marker(): HTMLElement | null;
  bubble(): HTMLElement | null;
  receipts(): Array<Record<string, unknown>>;
  act(action: 'click' | 'type' | 'scroll', args: Record<string, unknown>): Promise<Record<string, unknown>>;
  duringDraw: { next?: () => void };
  close(): void;
}

async function openCursorPage(ctx: SimWorldScenarioContext, boxes: Record<string, [number, number]>): Promise<CursorPage> {
  const dom = new JSDOM(LINKS, { runScripts: 'outside-only', url: 'https://example.test/' });
  const { window } = dom;
  const { document } = window;
  Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
  for (const [selector, [x, y]] of Object.entries(boxes)) {
    const node = document.querySelector(selector)!;
    node.getBoundingClientRect = () => new window.DOMRect(x, y, 20, 20);
    node.scrollIntoView = () => {};
  }
  let shadow: ShadowRoot | undefined;
  const attach = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) {
    shadow = attach.call(this, options);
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
    if (expression.includes('attachShadow') && duringDraw.next) {
      const change = duringDraw.next;
      duringDraw.next = undefined;
      change();
    }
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
    pane,
    window,
    mouse,
    hosts,
    marker,
    duringDraw,
    bubble: () => (marker()?.firstElementChild as HTMLElement | null) ?? null,
    receipts: () => receipts,
    act: (action, args) => (pane as unknown as { bridgeStep(a: string, b: Record<string, unknown>): Promise<Record<string, unknown>> }).bridgeStep(action, args),
    close: () => { pane.hide(); window.close(); },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELANOUS-BROWSER-AGENT-CURSOR',
    title: 'Browser agent cursor (#42948) draws per-Elan markers, clears after step receipt, holds stop markers for decision, and yields on takeover',
    async run(ctx) {
      const startedAt = performance.now();
      const failures: string[] = [];
      let checks = 0;
      const check = (name: string, actual: unknown, expected: unknown) => {
        checks += 1;
        ctx.recorder.event('cursor.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      };

      // 1. Per-Elan colours (distinct per Elan, stable on reuse, fixed overrides, default fallback)
      ctx.recorder.step('per-elan-colors');
      const book = memberColorBook();
      const scout = book('elan:quote-scout');
      const writer = book('elan:quote-writer');
      check('two Elans get distinct colours', scout !== writer, true);
      check('same Elan keeps its assigned colour', book('elan:quote-scout'), scout);
      check('fixed member UX colour', book('UX'), EXPECTED_FIXED_UX);
      check('fixed member TC colour', book('TC'), EXPECTED_FIXED_TC);
      check('no member uses default colour', book(undefined), EXPECTED_DEFAULT_COLOR);
      const many = Array.from({ length: 11 }, (_, i) => book(`elan:${i}`));
      check('palette issues 8 distinct colours before repeating', new Set([scout, writer, ...many.slice(0, 6)]).size, 8);
      check('all assigned Elan colours belong to the palette', many.every((c) => EXPECTED_PALETTE.includes(c)), true);

      const p1 = await openCursorPage(ctx, { '#a': [40, 60], '#b': [200, 60], '#pay': [300, 300] });
      try {
        await p1.pane.agentAction('click', { selector: '#a', cursorMember: 'elan:scene-red' });
        const redBg = p1.marker()?.style.background ?? '';
        await p1.pane.agentAction('click', { selector: '#b', cursorMember: 'elan:scene-blue' });
        const blueBg = p1.marker()?.style.background ?? '';
        check('page markers show distinct Elan colours', [Boolean(redBg), Boolean(blueBg), redBg !== blueBg], [true, true, true]);
      } finally { p1.close(); }

      // 2. Clears after step receipt; stop marker stays until decided (and older decision leaves newer marker)
      ctx.recorder.step('clears-after-receipt-and-stop-card-decide');
      const p2 = await openCursorPage(ctx, { '#a': [40, 60], '#pay': [300, 300] });
      const decide = (cardId: unknown, answer: 'approve' | 'decline') =>
        (p2.pane as unknown as { world: { op(c: Record<string, unknown>): Promise<unknown> } }).world.op({ op: 'decide', cardId, answer });
      const cardOf = (out: Record<string, unknown>) => (out.confirmation as { cardId?: unknown } | undefined)?.cardId;
      try {
        const clicked = await p2.act('click', { selector: '#a' });
        check('step ran and receipt recorded with marker shown', [clicked.clicked, p2.receipts().at(-1)?.action, p2.hosts(), p2.bubble()?.textContent], ['#a', 'click', 1, 'click · Quotes']);
        await wait(500);
        check('marker clears shortly after receipt', p2.hosts(), 0);

        const paused = await p2.act('click', { selector: '#pay' });
        await wait(500);
        check('stop marker stays past receipt-clear window', [Boolean(paused.confirmation), p2.hosts(), p2.marker()?.firstChild?.textContent, typeof cardOf(paused)], [true, 1, 'Ⅱ', 'string']);
        await decide(cardOf(paused), 'approve');
        await wait(10);
        check('approving stop card removes its marker', p2.hosts(), 0);

        const firstStop = await p2.act('click', { selector: '#pay' });
        const secondStop = await p2.act('click', { selector: '#pay' });
        await decide(cardOf(firstStop), 'approve');
        await wait(10);
        check('deciding older card keeps newer stop marker', [p2.hosts(), p2.marker()?.firstChild?.textContent], [1, 'Ⅱ']);
        await decide(cardOf(secondStop), 'decline');
        await wait(10);
        check('declining newer card removes its marker', p2.hosts(), 0);
      } finally { p2.close(); }

      // 3. Person takeover removes marker immediately and agent yields (including mid-draw takeover)
      ctx.recorder.step('person-takeover-yields');
      const p3 = await openCursorPage(ctx, { '#a': [40, 60], '#pay': [300, 300] });
      try {
        await p3.act('click', { selector: '#pay' });
        check('stop marker present before takeover', p3.hosts(), 1);
        (p3.pane as unknown as { onToolbar(c: { cmd: string }): void }).onToolbar({ cmd: 'takeover' });
        await wait(10);
        check('takeover removes marker immediately', p3.hosts(), 0);
        const before = p3.mouse.length;
        const refused = await p3.act('click', { selector: '#a' }).then(() => 'ran', (err: { code?: string }) => err.code ?? 'error');
        check('agent yields after takeover', [refused, p3.mouse.length, p3.hosts()], ['handed-off', before, 0]);
      } finally { p3.close(); }

      const p4 = await openCursorPage(ctx, { '#a': [40, 60] });
      try {
        p4.duringDraw.next = () => (p4.pane as unknown as { onToolbar(c: { cmd: string }): void }).onToolbar({ cmd: 'takeover' });
        const before = p4.mouse.length;
        const raced = await p4.act('click', { selector: '#a' }).then(() => 'ran', (err: { code?: string }) => err.code ?? 'error');
        await wait(10);
        check('takeover during drawing removes marker and blocks input', [raced, p4.hosts(), p4.mouse.length], ['handed-off', 0, before]);
      } finally { p4.close(); }

      // 4. Two Elans on one tab + stale drawing token guard
      ctx.recorder.step('two-elans-and-stale-draw');
      const p5 = await openCursorPage(ctx, { '#a': [40, 60], '#b': [200, 60] });
      try {
        const [first, second] = await Promise.all([
          p5.pane.agentAction('click', { selector: '#a', cursorMember: 'elan:alpha' }),
          p5.pane.agentAction('click', { selector: '#b', cursorMember: 'elan:beta' }),
        ]);
        check('two overlapping Elans both execute', [first.clicked, second.clicked], ['#a', '#b']);
        check('one marker remains — the later Elan', [p5.hosts(), p5.bubble()?.textContent], [1, 'click · Prices']);
        check('distinct colours assigned to alpha and beta', cursorColorFor('elan:alpha') !== cursorColorFor('elan:beta'), true);
      } finally { p5.close(); }

      const dom = new JSDOM('<p>page</p>', { runScripts: 'outside-only', url: 'https://example.test/' });
      try {
        let shadow: ShadowRoot | undefined;
        const attach = dom.window.Element.prototype.attachShadow;
        dom.window.Element.prototype.attachShadow = function (o) { shadow = attach.call(this, o); return shadow; };
        dom.window.HTMLElement.prototype.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 10, 10);
        let release: (() => void) | undefined;
        let held = true;
        const cdp = async (method: string, params?: Record<string, unknown>) => {
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
          if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
          const expression = String(params?.expression);
          if (held && expression.includes('attachShadow')) { held = false; await new Promise<void>((r) => { release = r; }); }
          return { result: { value: dom.window.eval(expression) } };
        };
        const cursor = browserCursor(cdp);
        const older = cursor.show('click', { x: 10, y: 10, label: 'Older' }, false, 'elan:older');
        await wait(0);
        const newer = await cursor.show('click', { x: 50, y: 50, label: 'Newer' }, false, 'elan:newer');
        release?.();
        const olderToken = await older;
        const staleHosts = [...dom.window.document.documentElement.children].filter((n) => n.getAttribute('aria-hidden') === 'true').length;
        const staleBubble = (shadow?.host.isConnected ? shadow.firstElementChild?.firstElementChild?.textContent : null) ?? null;
        check('stale older drawing does not replace newer marker', [typeof newer, olderToken, staleHosts, staleBubble], ['number', false, 1, 'click · Newer']);
        await cursor.hide(typeof newer === 'number' ? newer - 1 : 0);
        check('older token hide leaves newer marker connected', shadow?.host.isConnected, true);
      } finally { dom.window.close(); }

      ctx.recorder.event('simkit.metric', {
        tasks: checks,
        completed: checks - failures.length,
        hints: 0,
        calls: checks,
        timeMs: Math.round(performance.now() - startedAt),
      });
      return failures.length ? { ok: false, reason: 'cursor-check-failed', diff: failures.join('\n') } : { ok: true };
    },
  },
];
