import { strict as assert } from 'node:assert';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import { _resetDebugForwarderForTest } from '../../../../apps/pwa/src/lib/debug';
import type { SimWorldScenario } from '../types.js';

// Fake only the browser device and daemon transport; the view, ACP client and log forwarder are real.
class Socket extends EventTarget {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  static instances: Socket[] = [];
  readyState = Socket.CONNECTING;
  binaryType = '';
  constructor(_url: string) { super(); Socket.instances.push(this); queueMicrotask(() => { this.readyState = Socket.OPEN; this.dispatchEvent(new Event('open')); }); }
  send(raw: string) {
    const request = JSON.parse(raw) as { id?: number; method?: string };
    if (request.id === undefined) return;
    const result = request.method === 'session/new' ? { sessionId: 'session' }
      : request.method === 'terminal/spawn' ? { status: 'attached', snapshot: '' } : {};
    queueMicrotask(() => this.message({ jsonrpc: '2.0', id: request.id, result }));
  }
  message(frame: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) })); }
  close() { this.readyState = Socket.CLOSED; }
}
function update(terminalId: string, data: string) {
  const text = `[elanous/term/terminalOutput] ${terminalId}\n${JSON.stringify({ terminalId, data })}\n<<elanous-term-end ${terminalId}>>`;
  return { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } } } };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-FRAME-LOG-OFF', title: 'Terminal output reaches four panes without flooding the daemon log',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
    const names = ['window', 'document', 'navigator', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT', 'fetch', 'WebSocket', 'localStorage'] as const;
    const previous = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    const oldDebug = console.debug;
    let root: { render(element: unknown): void; unmount(): void } | undefined;
    let act: ((fn: () => void | Promise<void>) => Promise<void>) | undefined;
    const logPath = join(ctx.universeRoot, 'daemon-log.jsonl');
    writeFileSync(logPath, '');
    try {
      const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
      put('window', dom.window); put('document', dom.window.document); put('navigator', dom.window.navigator); put('localStorage', dom.window.localStorage);
      put('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
      put('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
      put('IS_REACT_ACT_ENVIRONMENT', true); put('WebSocket', Socket);
      put('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/v1/debug-logs/batch')) {
          const body = JSON.parse(String(init?.body)) as { records: unknown[] };
          appendFileSync(logPath, body.records.map(row => JSON.stringify(row) + '\n').join(''));
          return new Response('{}', { status: 200 });
        }
        throw new Error(`unexpected synthetic request: ${String(input)}`);
      });
      dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof dom.window.HTMLCanvasElement.prototype.getContext;
      console.debug = () => {};
      _resetDebugForwarderForTest(); Socket.instances = [];
      const require = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
      const React = require('react') as { act(fn: () => void | Promise<void>): Promise<void>; createElement(...args: unknown[]): unknown };
      act = React.act;
      const { createRoot } = require('react-dom/client') as { createRoot(el: Element): { render(el: unknown): void; unmount(): void } };
      const { TerminalView } = await import('../../../../apps/pwa/src/components/terminal/TerminalView');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
      const client = new DaemonClient({ baseUrl: 'http://daemon', token: '', provider: 'test' });
      root = createRoot(dom.window.document.getElementById('root')!);
      await React.act(async () => {
        root!.render(React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: 'http://daemon' }, setSessionId() {}, setConfig() {}, sessionId: 'session' } },
          ...['one', 'two', 'three', 'four'].map(terminalId => React.createElement(TerminalView, { key: terminalId, mode: 'own', sessionId: 'session', terminalId, cwd: ctx.universeRoot }))));
        await Bun.sleep(100);
      });
      assert.equal(dom.window.document.querySelectorAll('[data-terminal-mode="own"]').length, 4, 'four real terminal views mounted');
      assert.equal(Socket.instances.length, 1, 'four panes share the real ACP connection');
      const ws = Socket.instances[0]!;
      ws.message(update('one', 'warmup'));
      await Bun.sleep(1800);
      const before = readFileSync(logPath, 'utf8');
      assert.ok(before.includes('webterm.acp.frame.in'), 'daemon received startup logs');
      const hosts = [...dom.window.document.querySelectorAll('[data-xterm-host]')] as Array<Element & { __elanousTerm?: { write(data: string): void } }>;
      const bytes = [0, 0, 0, 0];
      for (const [index, host] of hosts.entries()) {
        const terminal = host.__elanousTerm;
        assert.ok(terminal, 'each real view owns a terminal');
        const write = terminal.write.bind(terminal);
        terminal.write = data => { bytes[index]! += data.length; write(data); };
      }
      const output = 'x'.repeat(8192);
      for (let i = 0; i < 640; i++) ws.message(update('one', output));
      await Bun.sleep(1800);
      assert.deepEqual(bytes, [5242880, 0, 0, 0], 'all 5 MiB reaches only the addressed terminal');
      assert.equal(readFileSync(logPath, 'utf8'), before, '5 MiB output must add zero daemon log bytes');
      ctx.recorder.event('terminal.output', { panes: 4, chunks: 640, bytes: 5242880, logBytesAdded: 0 });
      ws.message({ jsonrpc: '2.0', id: 999, error: { code: -32000, message: 'synthetic error' } });
      ws.message({ jsonrpc: '2.0', method: 'other/notice', params: {} });
      await Bun.sleep(1800);
      const after = readFileSync(logPath, 'utf8').slice(before.length);
      const rows = after.trim().split('\n').map(line => JSON.parse(line) as { category: string; data?: { id?: number; method?: string } });
      assert.equal(rows.filter(row => row.category === 'webterm.acp.frame.in' && row.data?.id === 999).length, 1, 'error frame logged once');
      assert.equal(rows.filter(row => row.category === 'webterm.acp.frame.in' && row.data?.method === 'other/notice').length, 1, 'non-stream frame logged once');
      ctx.recorder.event('terminal.nonstream', { errorFramesLogged: 1, nonstreamFramesLogged: 1 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      if (root && act) await act(async () => root!.unmount());
      dom.window.close(); console.debug = oldDebug; _resetDebugForwarderForTest();
      for (const name of names) { const descriptor = previous.get(name); if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); }
    }
  },
}];
