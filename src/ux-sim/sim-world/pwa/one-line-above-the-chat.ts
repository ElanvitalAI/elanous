// ONE-LINE-ABOVE-THE-CHAT: the shipped phone chat and notice center with a played daemon and clock.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-LINE-ABOVE-THE-CHAT',
  title: 'A question appears above the phone chat, is answered, and the computer goes away',
  async run({ recorder }) {
    // Browser-sensitive modules cache their environment at import time; keep them out of the caller's process.
    const script = `import { runPhoneScene } from ${JSON.stringify(import.meta.url)};
      const events = [];
      const result = await runPhoneScene({ recorder: { event: (...args) => events.push(args) } });
      console.log('PHONE_SCENE_RESULT:' + JSON.stringify({ result, events }));
      process.exit(0);`;
    const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const line = stdout.split('\n').find((value) => value.startsWith('PHONE_SCENE_RESULT:'));
    if (exit !== 0 || !line) return { ok: false, diff: `Phone scene process failed (${exit}): ${stderr}` };
    const data = JSON.parse(line.slice('PHONE_SCENE_RESULT:'.length)) as { result: SimWorldScenarioOutcome; events: [string, Record<string, unknown>][] };
    for (const [name, payload] of data.events) recorder.event(name, payload);
    return data.result;
  },
}];

export async function runPhoneScene({ recorder }: Pick<Parameters<SimWorldScenario['run']>[0], 'recorder'>): Promise<SimWorldScenarioOutcome> {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://pwa.test/app/chat/', pretendToBeVisual: true });
    const win = dom.window, doc = win.document;
    Object.defineProperty(win, 'innerWidth', { value: 402 });
    Object.defineProperty(win, 'innerHeight', { value: 874 });
    Object.defineProperty(win.navigator, 'language', { value: 'ko-KR' });
    Object.defineProperty(win, 'matchMedia', { value: (query: string) => Object.assign(new win.EventTarget(), { matches: query === '(max-width: 640px)', media: query }) });
    let visible = true, waiting = 0, running = 0, online = true, ticks = 0;
    Object.defineProperty(doc, 'visibilityState', { get: () => visible ? 'visible' : 'hidden' });
    let poll: (() => void) | undefined;
    const originalInterval = win.setInterval.bind(win);
    win.setInterval = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay === 20_000 && typeof handler === 'function') { poll = handler as () => void; return 987; }
      return originalInterval(handler, delay, ...args);
    }) as typeof win.setInterval;
    const notice = { key: 'approval:scene', kind: 'approval', name: '', n: 1, url: '/app/chat/', at: Date.now(), waits: true, over: false, answers: true };
    const list = () => ({ waiting, items: waiting ? [notice] : [], settings: { computer: true, phone: true, quiet: { on: false, from: '', to: '' } } });
    const externalFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), win.location.href).pathname;
      if (path === '/v1/notices/answer') { const body = JSON.parse(String(init?.body)); if (body.key === notice.key && body.yes === true) waiting = 0; return Response.json(list()); }
      if (path === '/v1/notices') return Response.json(list());
      if (path === '/v1/notices/here') return Response.json({ waiting, show: [], over: [] });
      return new Response(null, { status: 503 });
    };
    const originals = Object.getOwnPropertyDescriptors(globalThis);
    const globals = { window: win, document: doc, navigator: win.navigator, localStorage: win.localStorage, Element: win.Element, HTMLElement: win.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true, fetch: externalFetch };
    for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    const client = {
      fetchJson: async (path: string) => {
        if (path === '/v1/glance') { ticks++; if (!online) throw new Error('offline'); return { waits: waiting, runs: running }; }
        if (path === '/v1/notices') return list();
        if (path.startsWith('/v1/sessions/store')) return { sessions: [] };
        return {};
      },
      fetchResponse: async () => Response.json({ items: [], decisions: [] }),
      connectAcp: () => ({ ready: Promise.resolve('scene'), on: () => () => {}, onAny: () => () => {}, onRequest: () => () => {}, close: () => {}, send: async () => ({}) }),
      sessionStoreEventsUrl: () => '', subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {}, voiceWsUrl: () => '',
    };
    let unmount: (() => Promise<void>) | undefined;
    const failures: string[] = [];
    const check = (condition: boolean, expected: string, seen: unknown) => { if (!condition) failures.push(`expected ${expected}; saw ${JSON.stringify(seen)}`); };
    try {
      const { createElement, act } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { ChatPanel } = await import('../../../../apps/pwa/src/components/chat/ChatPanel');
      const { NoticeCenter } = await import('../../../../apps/pwa/src/components/notices/NoticeCenter');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
      const { setNotices } = await import('../../../../apps/pwa/src/lib/notices');
      setNotices({ known: false, waiting: 0, items: [], open: false });
      const page = createRoot(doc.getElementById('root')!);
      unmount = () => act(async () => { page.unmount(); });
      await act(async () => { page.render(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: win.location.origin, token: 'scene', provider: '' }, sessionId: 'scene', setSessionId() {}, setConfig() {} } }, createElement(ChatPanel, { mobileSimple: true, showConversationList: true }), createElement(NoticeCenter))); });
      const line = () => doc.querySelector('[data-el="phone.now"]');
      check(!line(), 'no line for empty glance', line()?.textContent);
      check(!!poll, 'a 20-second refresh timer', !!poll);
      waiting = 1; running = 3;
      await act(async () => { poll?.(); });
      check(line()?.textContent?.includes('결정 1') === true && line()?.textContent?.includes('도는 일 3') === true, 'decision 1 and running 3', line()?.textContent);
      const runLink = line()?.querySelector('a');
      check(runLink?.getAttribute('href') === '/live-run', 'running opens the existing run list', runLink?.getAttribute('href'));
      const button = line()?.querySelector('button');
      await act(async () => { button?.click(); });
      const panel = doc.querySelector('[data-el="notices.panel"]');
      check(!!panel, 'one press opens the waiting question', doc.body.textContent?.slice(0, 400));
      const answer = [...(panel?.querySelectorAll('button') ?? [])].find(b => b.textContent?.trim() === '허용');
      check(!!answer, 'an allow button for the first question', panel?.textContent);
      await act(async () => { answer?.click(); });
      running = 0;
      await act(async () => { poll?.(); });
      check(waiting === 0 && !line(), 'answered question removes the line', { waiting, line: line()?.textContent });
      online = false;
      await act(async () => { poll?.(); });
      check(line()?.textContent?.includes('닿지 않아요') === true && line()?.textContent?.includes('마지막') === true, 'unreachable and last successful time, not zero', line()?.textContent);
      const before = ticks;
      visible = false;
      await act(async () => { doc.dispatchEvent(new win.Event('visibilitychange')); poll?.(); });
      check(ticks === before, 'no reads while hidden', { before, after: ticks });
      online = true; waiting = 1; visible = true;
      await act(async () => { doc.dispatchEvent(new win.Event('visibilitychange')); });
      check(ticks > before && line()?.textContent?.includes('결정 1') === true, 'refresh on return to app', { ticks, line: line()?.textContent });
      recorder.event('pwa.one-line-above-the-chat', { checks: 9, failures: failures.length });
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      await unmount?.();
      win.close();
      for (const name of Object.keys(globals)) { if (originals[name]) Object.defineProperty(globalThis, name, originals[name]); else Reflect.deleteProperty(globalThis, name); }
    }
}
