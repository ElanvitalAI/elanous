// The real page and Ghostty WASM, with a synthetic PTY socket and display geometry.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-KEEPS-5000-LINES',
  title: 'The page terminal keeps 5,000 lines within a byte bound',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://device/', pretendToBeVisual: true });
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const install = (key: string, value: unknown) => { saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); };
    const sockets: FakeSocket[] = [];
    class FakeSocket extends dom.window.EventTarget {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      readyState = 0; binaryType = '';
      constructor(_url: string) { super(); sockets.push(this); queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new dom.window.Event('open')); }); }
      send(raw: string) {
        const frame = JSON.parse(raw) as { id: number; method: string };
        const result = frame.method === 'initialize' ? {} : frame.method === 'session/new' ? { sessionId: 'session' } : frame.method === 'terminal/spawn' ? { status: 'attached', snapshot: '', shell: 'shell', at: 0 } : {};
        queueMicrotask(() => this.dispatchEvent(new dom.window.MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }) })));
      }
      output(data: string, terminalId: string) {
        const text = `[elanous/term/terminalOutput] ${terminalId}\n${JSON.stringify({ terminalId, data })}\n<<elanous-term-end ${terminalId}>>`;
        this.dispatchEvent(new dom.window.MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } } } }) }));
      }
      close() { this.readyState = 3; }
    }
    install('window', dom.window); install('document', dom.window.document); install('navigator', dom.window.navigator);
    install('WebSocket', FakeSocket); install('IS_REACT_ACT_ENVIRONMENT', true);
    install('fetch', async () => new Response(readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url)), { status: 200 }));
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null });
    Object.defineProperty(dom.window, 'matchMedia', { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    let width = 80 * 8;
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 40 * 16 });
    try {
      const React = requirePwa('react') as { createElement: (...args: any[]) => any; act: (fn: () => Promise<void> | void) => Promise<void> };
      const { createRoot } = requirePwa('react-dom/client') as { createRoot: (element: Element) => { render(node: unknown): void; unmount(): void } };
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { DaemonClient } = await import('../../../../apps/pwa/src/lib/daemon-client.js');
      const { XtermView } = await import('../../../../apps/pwa/src/components/terminal/TerminalView.js');
      const client = new DaemonClient({ baseUrl: 'http://device', token: '', provider: 'anthropic' });
      const root = createRoot(dom.window.document.getElementById('root')!);
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      try {
        for (const [cols, coloured] of [[80, false], [200, false], [200, true]] as const) {
          width = cols * 8;
          const id = `terminal-${cols}-${coloured}`;
          await React.act(async () => {
            root.render(React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: 'http://device', token: '', provider: 'anthropic' }, setConfig() {}, sessionId: 'session', setSessionId() {} } }, React.createElement(XtermView, { key: id, terminalId: id, sessionId: 'session' })));
            await wait(100);
          });
          const host = dom.window.document.querySelector('[data-xterm-host]') as (HTMLElement & { __elanousTerm?: { whenReady(): Promise<void>; cols: number; rows: number; buffer: { active: { baseY: number } } } }) | null;
          const terminal = host?.__elanousTerm;
          if (!terminal) return { ok: false, reason: 'page terminal missing', diff: 'No terminal attached to the page host' };
          await terminal.whenReady();
          if (terminal.cols !== cols || terminal.rows !== 40) return { ok: false, reason: 'display geometry', diff: `${terminal.cols}x${terminal.rows}` };
          const word = (line: number, n: number) => `\x1b[38;2;${[line * 7 + n * 13, n * 9, line].map((c) => c % 256).join(';')}mword    `;
          await React.act(async () => {
            for (let i = 0; i < 12_000; i += 100) {
              const data = Array.from({ length: 100 }, (_, n) => coloured ? `${Array.from({ length: 24 }, (_, w) => word(i + n, w)).join('')}\x1b[0m\r\n` : `${String(i + n).padEnd(cols - 1, 'x')}\r\n`).join('');
              for (const socket of sockets) if (socket.readyState === 1) socket.output(data, id);
            }
            await wait(20);
          });
          const kept = terminal.buffer.active.baseY;
          const ok = coloured ? kept > 2_000 && kept < 4_500 : kept > 4_000 && kept <= 5_000;
          ctx.recorder.event('desktop.terminal-scrollback.check', { cols, coloured, linesWritten: 12_000, kept, ok });
          if (!ok) return { ok: false, reason: 'scrollback bound', diff: JSON.stringify({ cols, coloured, kept }) };
        }
        return { ok: true };
      } finally { await React.act(async () => root.unmount()); }
    } finally {
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as unknown as Record<string, unknown>)[key]; }
      dom.window.close();
    }
  },
}];
