// Drive the actual PWA view and ACP client in a browser with only the socket,
// canvas and time supplied by the world. Ghostty's real WASM holds the screens.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { formatElanousTermEnvelope } from '../../../acp/elanous-extensions.js';
import type { SimWorldScenario } from '../types.js';

const pwaRequire = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-VIEW-COMES-BACK-EVERY-TIME',
  title: 'Five terminals recover after service restarts',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://device/', pretendToBeVisual: true });
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const install = (key: string, value: unknown) => { saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); };
    const realSetTimeout = globalThis.setTimeout;
    const polls = new Set<() => void>();
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));
    let cycle = 0;
    let lose = false;
    let daemonIds = ['t1', 't2', 't3', 't4', 't5'];
    const requests: Array<{ cycle: number; id: string; method: string }> = [];
    const inputs: Array<{ cycle: number; id: string; data: string }> = [];
    const sockets: FakeSocket[] = [];
    // Two new terminals with a start line: the service refuses the first start of one, and answers the first start of the
    // other only after the view has asked again. As in the real service the first ask starts the shell, the next attaches.
    const REFUSED = 'n1', LATE = 'n2', START = 'start-once\r';
    const newAsks = new Map<string, number>();
    let answerLate: (() => void) | null = null;
    class FakeSocket extends dom.window.EventTarget {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      readyState = 0; binaryType = '';
      constructor(_url: string) { super(); sockets.push(this); queueMicrotask(() => { if (this.readyState === 0) { this.readyState = 1; this.dispatchEvent(new dom.window.Event('open')); } }); }
      send(raw: string) {
        const frame = JSON.parse(raw) as { id: number; method: string; params: { terminalId?: string; data?: string } };
        const id = frame.params?.terminalId ?? '';
        requests.push({ cycle, id, method: frame.method });
        if (frame.method === 'terminal/spawn' && lose && id === 't1') { lose = false; return; }
        if (frame.method === 'terminal/input') inputs.push({ cycle, id, data: frame.params.data ?? '' });
        const answer = (result: unknown) => { queueMicrotask(() => { if (this.readyState === 1) this.dispatchEvent(new dom.window.MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }) })); }); };
        if (frame.method === 'terminal/input' && (id === REFUSED || id === LATE)) {
          const data = `\r\nran ${JSON.stringify(frame.params.data)}`;
          answer({ delivered: true });
          queueMicrotask(() => this.dispatchEvent(new dom.window.MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session',
            update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: formatElanousTermEnvelope({ method: 'terminalOutput', payload: { terminalId: id, data } }) } } } }) })));
          return;
        }
        if (frame.method === 'terminal/spawn' && (id === REFUSED || id === LATE)) {
          const asks = (newAsks.get(id) ?? 0) + 1; newAsks.set(id, asks);
          if (id === REFUSED) return answer(asks === 1 ? { error: 'spawn_failed', reason: 'busy' } : { status: asks === 2 ? 'spawned' : 'attached' });
          if (asks === 1) { answerLate = () => answer({ status: 'spawned' }); return; }
          answerLate?.(); answerLate = null;
          return answer({ status: 'attached', snapshot: '$ late' });
        }
        const result = frame.method === 'initialize' ? {} : frame.method === 'session/new' ? { sessionId: 'session' }
          : frame.method === 'terminal/list' ? { terminals: daemonIds.map((terminalId) => ({ terminalId, isAlive: true })) }
          : frame.method === 'terminal/spawn' ? { status: 'attached', snapshot: `$ ${id} cycle ${cycle}`, shell: `shell-${cycle}`, at: 0 }
            : { delivered: true };
        answer(result);
      }
      close() { if (this.readyState >= 2) return; this.readyState = 3; this.dispatchEvent(new dom.window.CloseEvent('close', { code: 1000 })); }
      restart() { if (this.readyState !== 1) return; this.readyState = 3; this.dispatchEvent(new dom.window.CloseEvent('close', { code: 1006 })); }
    }
    install('window', dom.window); install('document', dom.window.document); install('navigator', dom.window.navigator);
    install('WebSocket', FakeSocket); install('IS_REACT_ACT_ENVIRONMENT', true);
    install('fetch', async () => new Response(wasm, { status: 200 }));
    // Preserve ordering while shortening only the terminal reconnect/recovery delays.
    install('setTimeout', ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => realSetTimeout(fn, ms === 1_000 ? 15 : ms === 5_000 ? 80 : ms, ...args)) as typeof setTimeout);
    install('setInterval', ((fn: () => void, ms?: number) => { if (ms === 15_000) { polls.add(fn); return fn; } return realSetInterval(fn, ms); }) as typeof setInterval);
    install('clearInterval', ((id: ReturnType<typeof setInterval> | (() => void)) => { if (typeof id === 'function') polls.delete(id); else realClearInterval(id); }) as typeof clearInterval);
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null });
    Object.defineProperty(dom.window, 'matchMedia', { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    try {
      const React = pwaRequire('react') as {
        createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown;
        useState: <T>(initial: T) => [T, (value: T) => void];
        act: (fn: () => Promise<void> | void) => Promise<void>;
      };
      const { createRoot } = pwaRequire('react-dom/client') as { createRoot: (element: Element) => { render(node: unknown): void; unmount(): void } };
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { DaemonClient } = await import('../../../../apps/pwa/src/lib/daemon-client.js');
      const { XtermView } = await import('../../../../apps/pwa/src/components/terminal/TerminalView.js');
      const { TerminalTabs } = await import('../../../../apps/pwa/src/components/terminal/TerminalTabs.js');
      const { sendToTerminal } = await import('../../../../apps/pwa/src/components/terminal/terminal-input-registry.js');
      const client = new DaemonClient({ baseUrl: 'http://device', token: '', provider: 'anthropic' });
      const root = createRoot(dom.window.document.getElementById('root')!);
      const ids = ['t1', 't2', 't3', 't4', 't5'];
      dom.window.localStorage.setItem('elanous.webterm.tabs', JSON.stringify(ids));
      function App() {
        const [tabs, setTabs] = React.useState<readonly string[]>(ids);
        const [active, setActive] = React.useState<string | null>('t1');
        return React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: 'http://device', token: '', provider: 'anthropic' }, setConfig() {}, sessionId: 'session', setSessionId() {} } },
          React.createElement(TerminalTabs, { activeId: active, onActiveChange: setActive, onTabsChange: setTabs }),
          tabs.map((id) => React.createElement(XtermView, { key: id, terminalId: id, sessionId: 'session' })));
      }
      const draw = () => root.render(React.createElement(App));
      // React draws only when an act ends: a long one would hold the next connection back, so time passes in short ones.
      const tick = async (ms = 40) => { for (let at = 0; at < ms; at += 10) await React.act(async () => { await new Promise((r) => realSetTimeout(r, 10)); }); };
      /** Wait for the thing itself; the time is only the end of the patience, so a slow computer reads the same. */
      const until = async (seen: () => boolean) => { for (const end = performance.now() + 5_000; performance.now() < end && !seen();) await tick(10); return seen(); };
      const screens = () => [...dom.window.document.querySelectorAll('[data-xterm-host]')].map((host) => {
        const term = (host as HTMLDivElement & { __elanousTerm?: { whenReady(): Promise<void>; buffer: { active: { length: number; getLine(y: number): { translateToString(trim: boolean): string } | undefined } } } }).__elanousTerm;
        if (!term) return null;
        return Array.from({ length: term.buffer.active.length }, (_, y) => term.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
      });
      try {
        await React.act(async () => { draw(); });
        await tick(100);
        let cyclesOk = true;
        for (cycle = 1; cycle <= 10; cycle++) {
          await React.act(async () => { for (const socket of [...sockets]) socket.restart(); });
          if (!await until(() => { const now = screens(); return now.length === 5 && ids.every((id, i) => now[i]?.includes(`$ ${id} cycle ${cycle}`)); })) cyclesOk = false;
          for (const id of ids) sendToTerminal(id, `probe-${cycle}`);
          await until(() => inputs.filter((v) => v.cycle === cycle).length >= 5);
          await tick();
          if (inputs.filter((v) => v.cycle === cycle && v.data === `probe-${cycle}`).length !== 5) cyclesOk = false;
        }
        cycle = 11; lose = true;
        await React.act(async () => { for (const socket of [...sockets]) socket.restart(); });
        await until(() => screens()[0]?.includes('$ t1 cycle 11') ?? false);
        await tick(130);
        const retryCount = requests.filter((r) => r.cycle === 11 && r.id === 't1' && r.method === 'terminal/spawn').length;
        const recovered = screens()[0]?.includes('$ t1 cycle 11') ?? false;
        cycle = 12; lose = true;
        await React.act(async () => { for (const socket of [...sockets]) socket.restart(); });
        await until(() => requests.some((r) => r.cycle === 12 && r.id === 't1' && r.method === 'terminal/spawn'));
        const beforeClose = requests.filter((r) => r.cycle === 12 && r.id === 't1' && r.method === 'terminal/spawn').length;
        await React.act(async () => { (dom.window.document.querySelector('[aria-label="remove t1 locally"]') as HTMLButtonElement).click(); });
        daemonIds = ['t2', 't3', 't4', 't5'];
        await React.act(async () => { for (const poll of polls) poll(); });
        await tick(30);
        daemonIds = ['t1', 't2', 't3', 't4', 't5'];
        await React.act(async () => { for (const poll of polls) poll(); });
        await tick(120);
        const afterClose = requests.filter((r) => r.cycle === 12 && r.id === 't1' && r.method === 'terminal/spawn').length;
        const oldCount = screens().length;
        const newText = (i: number) => screens()[oldCount + i] ?? '';
        // A second page of the same client opens the two new terminals.
        const place = dom.window.document.body.appendChild(dom.window.document.createElement('div'));
        const newRoot = createRoot(place);
        const seen: Record<string, { asks: number; starts: number; shows: boolean; typed: boolean }> = {};
        try {
          await React.act(async () => { newRoot.render(React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: 'http://device', token: '', provider: 'anthropic' }, setConfig() {}, sessionId: 'session', setSessionId() {} } },
            [REFUSED, LATE].map((id) => React.createElement(XtermView, { key: id, terminalId: id, sessionId: 'session', startLine: START })))); });
          await until(() => [0, 1].every((i) => newText(i).includes('start-once')));
          for (const id of [REFUSED, LATE]) sendToTerminal(id, 'typed');
          await until(() => [0, 1].every((i) => newText(i).includes('typed')));
          await tick(150); // a second start line would come now
          [REFUSED, LATE].forEach((id, i) => {
            const text = newText(i);
            seen[id] = { asks: newAsks.get(id) ?? 0, starts: inputs.filter((v) => v.id === id && v.data.includes('start-once')).length,
              shows: text.includes('start-once'), typed: text.includes('typed') };
          });
        } finally { await React.act(async () => newRoot.unmount()); }
        const works = (id: string) => seen[id]?.asks === 2 && seen[id].starts === 1 && seen[id].shows && seen[id].typed;
        const checks = [
          { name: 'five prompts and usable inputs after each of ten restarts', ok: cyclesOk, observed: { cycles: 10, inputs: inputs.length } },
          { name: 'lost recovery request asks again', ok: retryCount === 2 && recovered, observed: { retryCount, recovered } },
          { name: 'closed terminal stays closed during recovery', ok: beforeClose === 1 && afterClose === 1 && oldCount === 4, observed: { beforeClose, afterClose, count: oldCount } },
          { name: 'a refused start is asked again: output, input and the start line once', ok: works(REFUSED), observed: seen },
          { name: 'a late first answer: output, input and the start line once', ok: works(LATE), observed: seen },
        ];
        for (const check of checks) ctx.recorder.event('desktop.terminal-recovery.check', check);
        const failed = checks.find((c) => !c.ok);
        return failed ? { ok: false, reason: failed.name, diff: JSON.stringify(failed.observed) } : { ok: true };
      } finally { await React.act(async () => root.unmount()); }
    } finally {
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as unknown as Record<string, unknown>)[key]; }
      dom.window.close();
    }
  },
}];
