// VIEW-BROWSER-AGENT-TAB A4 — the chat browser widget (PWA) follows the browser session actor by seq and resumes after a
// renderer restart from the last seq it drew. Real pieces end to end: the REAL BrowserSessionActor (its event list is the one
// record), the REAL desktop relay (apps/desktop/src/browser-actor-feed-relay.ts) whose page script is evaluated against a
// synthetic window, the REAL widget client (apps/pwa/src/lib/browser-actor-feed.ts) with a synthetic localStorage, and the
// REAL widget line rendered to markup. Synthetic events, synthetic clock. No shadow mode.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { liveSessionActor } from '../../../../apps/desktop/src/browser-pane-actor.js';
import { browserFactsFromOutput, browserWidget } from '../../../../apps/pwa/src/lib/browser-activity';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-runtime';
import { rig } from './fake-desktop-browser.js';
import { FakeWc, rig as fixtureRig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { BrowserSessionActor, findBrowserSession } from '../../../browser-shared/browser-session-actor.js';
import { BrowserActorFeedRelay, actorFeedScript, parseActorWatchLine, rememberCall, sessionForCall } from '../../../../apps/desktop/src/browser-actor-feed-relay.js';
import { BrowserActorFeedClient, type BrowserActorFeedEvent, type BrowserActorFeedFrame } from '../../../../apps/pwa/src/lib/browser-actor-feed';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: object) => unknown };
const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };
const widgetModule = '../../../../apps/pwa/src/components/chat/BrowserWidget.tsx';
const debugModule = '../../../../apps/pwa/src/lib/debug.ts';

const SECRET = 'hunter2-vault-value';

/** The app page as the desktop sees it: page scripts run against a synthetic window whose listeners are the mounted widgets. */
class Page {
  readonly scripts: string[] = [];
  /** Every frame the desktop sent (what crossed to the page, before the widget's own dedupe). */
  readonly frames: BrowserActorFeedFrame[] = [];
  private listeners: ((frame: BrowserActorFeedFrame) => void)[] = [];
  readonly relay: BrowserActorFeedRelay;
  constructor() {
    this.relay = new BrowserActorFeedRelay((frame) => { this.frames.push(frame); this.run(actorFeedScript(frame)); });
  }
  run(script: string): void {
    this.scripts.push(script);
    const win = { dispatchEvent: (e: { detail: BrowserActorFeedFrame }) => {
      for (const l of [...this.listeners]) l(e.detail);
      return true;
    } };
    class CustomEvent { constructor(readonly type: string, readonly init: { detail: BrowserActorFeedFrame }) {} get detail() { return this.init.detail; } }
    new Function('window', 'CustomEvent', script)(win, CustomEvent);
  }
  /** Mount one widget: its console lines go to the desktop's console hook (the same parse the shell uses). */
  mount(session: string, store: Map<string, string>): { client: BrowserActorFeedClient; drawn: (BrowserActorFeedEvent | 'ended')[]; lines: string[]; unmount: () => void } {
    const drawn: (BrowserActorFeedEvent | 'ended')[] = [];
    const lines: string[] = [];
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    const client = new BrowserActorFeedClient(session, storage, (line) => {
      lines.push(line);
      const watch = parseActorWatchLine(line);
      if (watch) this.relay.watch(watch);
    }, (event) => drawn.push(event ?? 'ended'));
    const listener = (frame: BrowserActorFeedFrame) => { client.receive(frame); };
    this.listeners.push(listener);
    client.connect();
    return { client, drawn, lines, unmount: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
  }
  /** The renderer restarts: every mounted widget is gone and the desktop drops its forwards (full page load). */
  restart(): void { this.listeners = []; this.relay.reset(); }
}

const seqs = (drawn: (BrowserActorFeedEvent | 'ended')[]) => drawn.map((d) => (d === 'ended' ? 'ended' : d.seq));
const kinds = (drawn: (BrowserActorFeedEvent | 'ended')[]) => drawn.map((d) => (d === 'ended' ? 'ended(frame)' : d.kind));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VIEW-BROWSER-AGENT-TAB-REPLAY',
  title: 'The chat browser widget resumes after a renderer restart from its last seen seq: no gap, no repeat, ended once, no secrets',
  async run(ctx: SimWorldScenarioContext) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-replay.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    const clock = { now: 1_700_000_000_000 + (ctx.seed ?? 0) * 1000 };
    const actors: BrowserSessionActor[] = [];
    const actor = (name: string) => {
      const a = new BrowserSessionActor({
        automatic: false, inbox: { explicitInboxDir: join(ctx.universeRoot, `inbox-${name}`) }, now: () => clock.now,
        command: () => undefined, handoff: () => undefined,
      });
      actors.push(a);
      return a;
    };
    const { BrowserActorLine } = await import(widgetModule) as { BrowserActorLine: (p: object) => unknown };
    const line = (view: unknown) => renderToStaticMarkup(createElement(BrowserActorLine, { view }));
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(home, { recursive: true });
    const r = rig(home);
    try {
      // C1 · producer path (A2 landed) — the REAL BrowserPane drives the agent tab; each admitted action's result names the
      // session actor it ran in; the chat's own widget data reads it; the widget follows that actor through the real relay.
      r.pane.show(false);
      const blocks: ChatBlock[] = [];
      const act = async (name: string, action: Parameters<typeof r.pane.agentAction>[0], args: Record<string, unknown>) => {
        const result = await r.pane.agentAction(action, args);
        const facts = browserFactsFromOutput(result, 0);
        blocks.push({ kind: 'tool_use', id: `t${blocks.length}`, name, status: 'done', ...(facts ? { browser: facts } : {}) } as ChatBlock);
        return result;
      };
      await act('desktop_browser_open', 'open', { url: `https://replay${ctx.seed}.example/` });
      const live = liveSessionActor(r.pane, 'agent');
      const widgetSession = browserWidget(blocks, true, clock.now)?.session ?? null;
      check('C1 the drive result names the live session actor and the widget data carries it', [widgetSession !== null, widgetSession === live?.session], [true, true]);
      const drivePage = new Page();
      const driveStore = new Map<string, string>();
      const driven = drivePage.mount(widgetSession ?? 'browser-none', driveStore);
      await act('desktop_browser_snapshot', 'snapshot', {});
      check('C1 the widget drew the pane\'s steps live (open · idle · snapshot · idle)', kinds(driven.drawn), ['step', 'idle', 'step', 'idle']);
      drivePage.restart();
      // E1 — while the renderer is down: a sign-in consent dialog opens and is answered, the agent acts, the inbox stops it.
      const settle = live?.beginDialogConsent();
      settle?.();
      await act('desktop_browser_snapshot', 'snapshot', {});
      live?.enqueue('stop');
      live?.drainInbox();
      check('the inbox Stop ended the pane\'s actor', [live?.active, liveSessionActor(r.pane, 'agent')], [false, undefined]);
      const reopened = drivePage.mount(widgetSession ?? 'browser-none', driveStore);
      check('C1 after the restart the widget asked after seq 4', reopened.lines.at(0)?.endsWith('"after":4}'), true);
      check('E1 the missed pane events arrive once, in order', kinds(reopened.drawn), ['waiting-for-consent', 'consent-resolved', 'step', 'idle', 'stopped']);
      check('C1 the drive drew 1..9 exactly once across the restart', [...seqs(driven.drawn), ...seqs(reopened.drawn)], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
      check('E2 no event detail crossed from the pane', drivePage.frames.flatMap((f) => f.events).some((e) => 'detail' in e), false);

      // r1d must — the FIRST action of a session waits on a sign-in consent dialog and the REAL BrowserWidget mounts only AFTER
      // the desktop's announcement went by (nobody heard it). The widget asks the desktop's call → session lookup by its own
      // call id, follows that session, shows the wait; a renderer restart and a remount with the same call keep following.
      {
        const SECRET_PASS = 'synthetic-pass-replay';
        const answer = Promise.withResolvers<number>();
        const asked = Promise.withResolvers<void>();
        const vault = { has: async (h: string) => ({ username: h === 'login.example', password: h === 'login.example' }), read: async () => ({ username: 'synthetic-user', password: SECRET_PASS }) };
        FakeWc.hook = (method, params, wc) => {
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F1' } } };
          if (method === 'Page.createIsolatedWorld') return { executionContextId: 77 };
          if (method === 'Runtime.evaluate' && params?.returnByValue === false) return { result: { type: 'object', subtype: 'node', objectId: 'pw-1' } };
          if (method === 'Runtime.callFunctionOn') {
            const fn = String(params?.functionDeclaration);
            if (fn.includes('location.hostname')) return { result: { value: new URL(wc.url).hostname } };
            if (fn.includes('compareDocumentPosition')) return { result: { type: 'object', subtype: 'node', objectId: 'user-1' } };
            return { result: { value: true } };
          }
          return undefined;
        };
        const f = fixtureRig({ vault: vault as never, dialogResponse: () => { asked.resolve(); return answer.promise; }, home: join(ctx.universeRoot, 'fixture-home') });
        // The chat page: a real DOM (linkedom) and the real React widget; page scripts arrive asynchronously, as executeJavaScript does.
        const { parseHTML } = requirePwa('linkedom') as { parseHTML: (html: string) => { window: Record<string, unknown> & { document: { getElementById(id: string): unknown } } } };
        const { act } = requirePwa('react') as { act: (fn: () => Promise<void>) => Promise<void> };
        const { createRoot } = requirePwa('react-dom/client') as { createRoot: (el: unknown) => { render(el: unknown): void; unmount(): void } };
        const { BrowserWidget } = await import(widgetModule) as { BrowserWidget: (p: object) => unknown };
        // The page's debug forwarder retries a daemon that a sandboxed scene never has — its timers would outlive the run.
        const { setDebugEnabled } = await import(debugModule) as { setDebugEnabled: (on: boolean) => void };
        setDebugEnabled(false);
        const g = globalThis as Record<string, unknown>;
        const keys = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'navigator', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'];
        const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
        const originalLog = console.log;
        const { window: dom } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
        const store = new Map<string, string>();
        const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
        const scripts: string[] = [];
        const deliver = (code: string) => {
          scripts.push(code);
          queueMicrotask(() => new Function('window', 'CustomEvent', code)(dom, dom.CustomEvent));
        };
        const relay = new BrowserActorFeedRelay((frame) => deliver(actorFeedScript(frame)));
        const asks: string[] = [];
        (f.pane as unknown as { window: { webContents: { executeJavaScript(code: string): Promise<unknown> } } }).window.webContents.executeJavaScript =
          async (code: string) => { if (code.includes('elanous:browser-actor')) deliver(code); return true; };
        const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
        const shown = () => {
          const el = (dom.document as unknown as { querySelector(q: string): { getAttribute(n: string): string | null; textContent: string } | null }).querySelector('[data-elanous-browser-actor]');
          return el ? [el.getAttribute('data-elanous-browser-actor'), el.getAttribute('data-elanous-browser-actor-seq'), el.textContent] : null;
        };
        let root: { render(el: unknown): void; unmount(): void } | undefined;
        try {
          for (const [k, value] of Object.entries({ window: dom, document: dom.document, HTMLElement: dom.HTMLElement, Node: dom.Node, Event: dom.Event,
            CustomEvent: dom.CustomEvent, navigator: { userAgent: 'Mozilla/5.0 Elanous Electron/39.0.0' }, localStorage, IS_REACT_ACT_ENVIRONMENT: true })) {
            Object.defineProperty(g, k, { value, configurable: true, writable: true });
          }
          console.log = (line: unknown) => { const text = String(line); asks.push(text); const req = parseActorWatchLine(text); if (req) relay.watch(req); };
          // A first session opens the page, then stops (the inbox) — the fill below is the first action of a NEW session.
          await f.pane.agentAction('open', { url: 'https://login.example/signin' });
          const first = liveSessionActor(f.pane as never, 'agent');
          first?.enqueue('stop');
          first?.drainInbox();
          await f.pane.agentAction('takeover', {});
          const fill = f.pane.agentAction('fill', { submit: true, callId: 'call-fill' });
          await asked.promise;
          await settle(); // the announcement went by: no widget was listening
          const fresh = liveSessionActor(f.pane as never, 'agent');
          // r1d edge — while the fill waits, 300 more calls go by, all in sessions that have ENDED (3 sessions · 100 steps each):
          // the lookup passes its cap (256), and the waiting call — the OLDEST entry — must still be answerable.
          for (let n = 0; n < 3; n++) {
            const done = actor(`flood-${n}`);
            for (let i = 0; i < 100; i++) rememberCall(`call-flood-${n}-${i}`, done.session);
            done.end('ended');
          }
          rememberCall('call-flood-last', actors.at(-1)!.session);
          check('r1d past the cap the waiting call is kept, ended calls make room',
            [sessionForCall('call-fill') === fresh?.session, sessionForCall('call-flood-0-0'), sessionForCall('call-flood-last') !== undefined], [true, undefined, true]);
          const turn: ChatBlock[] = [{ kind: 'tool_use', id: 'call-fill', name: 'desktop_browser_fill_credential', status: 'running', startedAt: 1 } as ChatBlock];
          const data = browserWidget(turn, true, clock.now);
          const mount = async () => {
            root = createRoot(dom.document.getElementById('root'));
            await act(async () => { root!.render(createElement(BrowserWidget, { data, streaming: true })); });
            await act(async () => { await settle(); });
          };
          await mount();
          check('r1d the widget mounted after the announcement asks by its own call, then watches that session',
            [asks[0], asks[1] === `elanous-browser-widget {"kind":"watch","session":"${fresh?.session}","after":0}`],
            ['elanous-browser-widget {"kind":"watch","call":"call-fill"}', true]);
          check('r1d while the dialog waits the real widget shows the wait', shown(), ['waiting-for-consent', '2', 'Waiting for your OK']);
          // The renderer restarts (the desktop drops its forwards) and the widget mounts again with the same call.
          await act(async () => { root!.unmount(); });
          relay.reset();
          asks.length = 0;
          await mount();
          check('r1d after a restart the same call finds its session again and resumes after seq 2',
            [asks[0], asks[1]?.endsWith(`"session":"${fresh?.session}","after":2}`)], ['elanous-browser-widget {"kind":"watch","call":"call-fill"}', true]);
          answer.resolve(0);
          const out = await fill;
          await act(async () => { await settle(); });
          check('r1d the answer and the finish arrive after the restart (consent-resolved · idle), the fill completes',
            [out.filled, out.actorSession === fresh?.session, shown()?.slice(0, 2), store.get(`elanous.browser-actor.lastSeq.${fresh?.session}`)],
            [true, true, ['idle', '4'], '4']);
          relay.watch({ call: 'call-other' });
          await settle();
          check('r1d an unknown call is answered «not yet», never with another call\'s session',
            scripts.filter((sc) => sc.includes('"call":"call-other"')).map((sc) => sc.includes('"session":""')), [true]);
          check('r1d no secret crossed to the page', scripts.some((sc) => sc.includes(SECRET_PASS)), false);
        } finally {
          try { if (root) await act(async () => { root!.unmount(); }); } catch { /* already unmounted */ }
          console.log = originalLog;
          setDebugEnabled(true);
          for (const [k, d] of saved) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
          FakeWc.hook = null;
          liveSessionActor(f.pane as never, 'agent')?.end();
        }
      }

      // C1 · U1 — ten synthetic actor events; the widget draws three, the renderer restarts, it resumes at four.
      const page = new Page();
      const store = new Map<string, string>();
      const a = actor('a');
      const first = page.mount(a.session, store);
      a.publish('step', 'Open page');
      a.publish('cursor', 'Search box');
      a.publish('step', `Type ${SECRET}`);
      check('C1 the widget drew the first three live, in order', seqs(first.drawn), [1, 2, 3]);
      // E1 — a live widget hearing the same seqs again (another card re-watched from 0) draws none of them twice.
      page.relay.watch({ session: a.session, after: 0 });
      check('E1 a live widget never redraws a seen seq', seqs(first.drawn), [1, 2, 3]);
      page.restart();
      // E1 — while the renderer is down: more work, a consent wait, its answer, a Take over, Continue, then Stop.
      a.publish('step', 'Click buy');
      a.waitForConsent(`card-${SECRET}`);
      a.enqueueConsentAnswer(`card-${SECRET}`);
      a.drainInbox();
      a.publish('step', 'Confirm');
      a.markHandedToPerson();
      a.markContinued();
      a.enqueue('stop');
      a.drainInbox();
      check('a stopped session takes no late event', a.publish('step', 'late'), false);
      const sent = page.frames.length;
      const second = page.mount(a.session, store);
      check('C1 the desktop replayed only after seq 3 (the actor buffer, nothing earlier crossed)', page.frames.slice(sent).map((f) => f.events.map((e) => e.seq)), [[4, 5, 6, 7, 8, 9, 10]]);
      check('C1 after the restart the widget asked after seq 3', second.lines, ['elanous-browser-widget {"kind":"watch","session":"' + a.session + '","after":3}']);
      check('E1 the missed events arrive once, in order (consent · Stop included)', kinds(second.drawn),
        ['step', 'waiting-for-consent', 'consent-resolved', 'step', 'handed-to-person', 'continued', 'stopped']);
      check('C1 together the two mounts drew 1..10 exactly once', [...seqs(first.drawn), ...seqs(second.drawn)], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      // E1 — a repeated frame and a repeated watch draw nothing again.
      const before = second.drawn.length;
      page.relay.watch({ session: a.session, after: 0 });
      second.client.connect();
      check('E1 a repeated replay draws no seen seq again', second.drawn.length - before, 0);
      check('E1 the card reads Stopped', /data-elanous-browser-actor="stopped"[^>]*data-elanous-browser-actor-seq="10"[^>]*>Stopped</.test(line(second.client.view)), true);

      // E1 — ended while away: a live session that ends during the restart.
      const b = actor('b');
      const storeB = new Map<string, string>();
      const watcher = page.mount(b.session, storeB);
      b.publish('step', 'Open page');
      page.restart();
      b.publish('step', 'Read page');
      b.end('ended');
      const back = page.mount(b.session, storeB);
      check('E1 ended during the restart arrives once after the missed step', [seqs(watcher.drawn), kinds(back.drawn)], [[1], ['step', 'ended']]);

      // E1 — a gap (a frame past the next seq) is not drawn; the widget asks again from its last seq.
      const c = actor('c');
      const gapPage = new Page();
      const storeC = new Map<string, string>();
      const gapped = gapPage.mount(c.session, storeC);
      c.publish('step', 'one');
      gapPage.run(actorFeedScript({ session: c.session, events: [{ session: c.session, seq: 3, at: clock.now, kind: 'step' }], ended: false }));
      check('E1 a gap is not drawn and is asked again after the last drawn seq', [seqs(gapped.drawn), gapped.lines.at(-1)?.endsWith('"after":1}')], [[1], true]);

      // E1 (r1 ②) — the very first frame after the first watch is already past the next seq: it is not drawn and the widget
      // asks again from the same seq (the first watch is not a re-ask); a second gap at that seq does not loop.
      const firstGapLines: string[] = [];
      const firstGapDrawn: number[] = [];
      const fresh = new BrowserActorFeedClient('browser-first-gap', null, (l) => firstGapLines.push(l), (e) => { if (e) firstGapDrawn.push(e.seq); });
      fresh.connect();
      const ahead = (seq: number): BrowserActorFeedFrame => ({ session: 'browser-first-gap', events: [{ session: 'browser-first-gap', seq, at: clock.now, kind: 'step' }], ended: false });
      fresh.receive(ahead(2));
      fresh.receive(ahead(2));
      fresh.receive({ session: 'browser-first-gap', events: [ahead(1).events[0]!, ahead(2).events[0]!], ended: false });
      check('E1 a gap in the first frame re-asks after 0 once, then the replay draws 1,2', [firstGapLines.map((l) => l.endsWith('"after":0}')), firstGapDrawn], [[true, true], [1, 2]]);

      // E2 (r1 ④) — ended sessions are remembered by the order they ENDED: 34 sessions ended newest-first keep the 32 that
      // ended last (the oldest-created), and a watch on an evicted one reads ended once.
      const fleet = Array.from({ length: 34 }, (_, i) => actor(`fleet-${i}`));
      for (const f of fleet) f.publish('step', 'work');
      rememberCall('call-fleet-first', fleet[33]!.session);
      rememberCall('call-fleet-kept', fleet[0]!.session);
      for (const f of [...fleet].reverse()) f.end('ended');
      check('E2 call → session lookups follow the same window (evicted session → no answer)',
        [sessionForCall('call-fleet-first'), sessionForCall('call-fleet-kept') === fleet[0]!.session], [undefined, true]);
      check('E2 eviction follows end order (first two ended are gone, the last 32 ended are kept)',
        [findBrowserSession(fleet[33]!.session), findBrowserSession(fleet[32]!.session), fleet.slice(0, 32).every((f) => findBrowserSession(f.session) === f)],
        [undefined, undefined, true]);
      const evicted = page.mount(fleet[33]!.session, new Map());
      check('E2 an evicted session reads ended once', kinds(evicted.drawn), ['ended(frame)']);

      // E2 — an unknown session and a long-ended one: «ended» once, never an empty card or a loop.
      const unknown = 'browser-00000000-0000-4000-8000-000000000000';
      const ghost = page.mount(unknown, new Map());
      ghost.client.connect();
      ghost.client.connect();
      check('E2 an unknown session reads ended once', kinds(ghost.drawn), ['ended(frame)']);
      check('E2 the unknown card says Ended', />Ended</.test(line(ghost.client.view)), true);
      page.restart();
      const again = page.mount(b.session, storeB);
      check('E2 a session that ended before the restart reads ended once, nothing redrawn', kinds(again.drawn), ['ended(frame)']);

      // E2 — no secret crosses: no detail field, no vault value, no card id in any page script.
      const scripts = [...page.scripts, ...gapPage.scripts].join('\n');
      check('E2 page scripts carry no event detail and no secret', [scripts.includes('"detail":"'), scripts.includes(SECRET), scripts.includes('card-')], [false, false, false]);
      check('the relay keeps no forward for ended sessions', page.relay.watching, 0);
    } finally {
      liveSessionActor(r.pane, 'agent')?.end();
      for (const a of actors) a.end();
      if (previous === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previous, previousSource);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
