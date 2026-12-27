// TERMINALS-SPLIT-SIMPLY-REST-U1-REST-C1-REST-REMAINING — Split right and down by key and button fill the area with working shells on a real server.
// Drives the real CellShell, CellArea, XtermView (Ghostty WASM), DaemonClient, and runAcpServer over loopback HTTP + WebSocket.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createSession } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type TermHandle = {
  whenReady(): Promise<void>;
  cols: number;
  rows: number;
  buffer: {
    active: {
      length: number;
      getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
    };
  };
};

function readTerminalText(term: TermHandle): string {
  const lines: string[] = [];
  for (let i = 0; i < term.buffer.active.length; i++) {
    const line = term.buffer.active.getLine(i)?.translateToString(true);
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-C1-REST-REMAINING',
    title: 'Split right and down by key and button fill the area with working shells on a real server',
    async run(ctx) {
      const wasmBytes = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));
      const sessionId = createSession().id;
      const stop = new AbortController();
      const { promise: accepted, resolve: accept } = Promise.withResolvers<AcpConnectionHandler>();
      const acpDone = runAcpServer({
        extMethodAllowlist: ['terminal/'],
        shutdownSignal: stop.signal,
        hasSession: (id) => id === sessionId,
        transportFactory: async (handler) => {
          accept(handler);
          return { kind: 'websocket', address: 'loopback', close: async () => {} };
        },
      });
      const currentHandler = await accepted;

      type Peer = { feed: WritableStreamDefaultWriter<Uint8Array> };
      const activeSockets = new Set<{ close(): void }>();
      let peerCount = 0;
      const server = Bun.serve<Peer | undefined>({
        port: 0,
        hostname: '127.0.0.1',
        fetch(req, srv) {
          const url = new URL(req.url);
          if (url.pathname === '/v1/acp') {
            return srv.upgrade(req, { data: undefined }) ? undefined : new Response('upgrade failed', { status: 400 });
          }
          if (url.pathname === '/v1/desktop/terminal-launchers') {
            return Response.json({
              launchers: [{ id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' }],
            });
          }
          if (url.pathname === '/v1/projects') return Response.json({ projects: [] });
          if (url.pathname === '/v1/desktop/overview') return Response.json({ panes: [] });
          if (url.pathname.endsWith('/ghostty-vt.wasm')) {
            return new Response(wasmBytes, { status: 200, headers: { 'content-type': 'application/wasm' } });
          }
          return Response.json({ items: [], decisions: [], messages: [], projects: [], organs: [] });
        },
        websocket: {
          open(ws) {
            peerCount += 1;
            activeSockets.add(ws);
            const inbound = new TransformStream<Uint8Array, Uint8Array>();
            ws.data = { feed: inbound.writable.getWriter() };
            void currentHandler({
              readable: inbound.readable,
              writable: new WritableStream<Uint8Array>({ write: (chunk) => { ws.send(chunk); } }),
              peerId: `peer-${peerCount}`,
              close: async () => ws.close(),
            });
          },
          message(ws, frame) {
            void ws.data?.feed.write(typeof frame === 'string' ? new TextEncoder().encode(frame) : new Uint8Array(frame)).catch(() => undefined);
          },
          close(ws) {
            activeSockets.delete(ws);
            void ws.data?.feed.close().catch(() => undefined);
          },
        },
      });

      const baseUrl = `http://127.0.0.1:${server.port}`;
      try {
        for (const how of ['button', 'key'] as const) {
          for (const direction of ['right', 'down'] as const) {
            const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
              url: `${baseUrl}/app/chat/`,
              pretendToBeVisual: true,
            });
            const saved = new Map<string, PropertyDescriptor | undefined>();
            const install = (key: string, value: unknown) => {
              saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
              Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
            };
            const originalFetch = globalThis.fetch;
            install('window', dom.window);
            install('document', dom.window.document);
            install('navigator', dom.window.navigator);
            install('IS_REACT_ACT_ENVIRONMENT', true);
            install('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
            install('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
            install('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
              const raw = String(input);
              if (raw.startsWith('/')) return originalFetch(`${baseUrl}${raw}`, init);
              return originalFetch(input, init);
            });
            dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof dom.window.HTMLCanvasElement.prototype.getContext;
            Object.defineProperty(dom.window, 'matchMedia', {
              configurable: true,
              value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
            });
            dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
            if (!dom.window.HTMLElement.prototype.scrollTo) {
              dom.window.HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
                const top = typeof options === 'number' ? y : options?.top;
                if (top !== undefined) this.scrollTop = top;
              };
            }

            const React = requirePwa('react') as {
              createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
              act: (fn: () => Promise<void> | void) => Promise<void>;
            };
            const { createRoot } = requirePwa('react-dom/client') as {
              createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void };
            };
            const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
            const { DaemonClient } = await import('../../../../apps/pwa/src/lib/daemon-client.js');
            const { CellShell } = await import('../../../../apps/pwa/src/components/cells/CellShell.js');
            const { XtermView } = await import('../../../../apps/pwa/src/components/terminal/TerminalView.js');
            const { sendToTerminal } = await import('../../../../apps/pwa/src/components/terminal/terminal-input-registry.js');

            const client = new DaemonClient({ baseUrl, token: '', provider: 'anthropic' });
            const root = createRoot(dom.window.document.getElementById('root')!);
            const act = async (fn: () => Promise<void> | void) => { await React.act(async () => { await fn(); }); };
            const settle = async () => { for (let i = 0; i < 3; i++) await act(() => wait(10)); };

            try {
              const RealTerminal = (props: Record<string, unknown>) => React.createElement(XtermView, { ...props, mode: 'own' });
              await act(() => {
                root.render(React.createElement(DaemonContext.Provider, {
                  value: { client, config: { baseUrl, token: '', provider: 'anthropic' }, setConfig: () => {}, sessionId, setSessionId: () => {} } as never,
                }, React.createElement(CellShell, {
                  desktopSpaces: true,
                  navigation: () => 'Sessions',
                  Terminal: RealTerminal,
                }, 'Conversation')));
              });
              await settle();

              const clickButton = async (text: string) => {
                const button = [...dom.window.document.querySelectorAll('button')].find((b) => b.textContent === text);
                if (!button) throw new Error(`Missing button ${text}`);
                await act(() => button.click());
              };

              await clickButton('Terminal');
              await settle();

              const area = dom.window.document.querySelector<HTMLElement>('[data-cells]');
              if (!area) return simWorldFailure('missing cell area');
              Object.defineProperty(area, 'clientWidth', { configurable: true, value: 1201 });
              Object.defineProperty(area, 'clientHeight', { configurable: true, value: 801 });
              Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 });
              await act(() => { dom.window.dispatchEvent(new dom.window.Event('resize')); });
              await settle();

              const triggerSplit = async (dir: 'right' | 'down') => {
                if (how === 'button') {
                  const summary = dom.window.document.querySelector<HTMLElement>('summary[aria-label="Split terminal"]');
                  if (summary) await act(() => summary.click());
                  await clickButton(dir === 'right' ? 'Split right' : 'Split down');
                } else {
                  const mac = /Mac/i.test(dom.window.navigator.platform || dom.window.navigator.userAgent);
                  const keys = mac
                    ? { key: 'd', metaKey: true, shiftKey: dir === 'down' }
                    : { key: 'd', ctrlKey: true, altKey: true, shiftKey: dir === 'down' };
                  await act(() => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { ...keys, bubbles: true })); });
                }
                await settle();
              };

              // First split opens the initial terminal cell; second split divides it in `direction`.
              await triggerSplit('right');
              await triggerSplit(direction);

              const cells = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
              const actual = cells.map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]);
              const expected = direction === 'right'
                ? [['0px', '0px', '601px', '801px'], ['601px', '0px', '600px', '801px']]
                : [['0px', '0px', '1201px', '401px'], ['0px', '401px', '1201px', '400px']];
              if (JSON.stringify(actual) !== JSON.stringify(expected)) {
                return simWorldFailure(`${how} ${direction} geometry: ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`);
              }

              // Wait for every pane's real XtermView + PTY shell on the real server, then verify I/O in each pane.
              const paneOutputs: Array<{ terminalId: string; marker: string; matched: boolean; isolated: boolean }> = [];
              const markers = cells.map((_, i) => `PANE_OK_${ctx.seed}_${how}_${direction}_${i}`);

              const handles: Array<{ terminalId: string; term: TermHandle }> = [];
              for (const cell of cells) {
                const terminalId = cell.dataset.cellSession ?? '';
                if (!terminalId) return simWorldFailure(`${how} ${direction}: missing terminalId on cell`);
                const deadline = Date.now() + 8000;
                let term: TermHandle | undefined;
                while (Date.now() < deadline) {
                  const host = cell.querySelector<HTMLElement & { __elanousTerm?: TermHandle }>('[data-xterm-host]');
                  if (host?.__elanousTerm) { term = host.__elanousTerm; break; }
                  await act(() => wait(50));
                }
                if (!term) return simWorldFailure(`${how} ${direction}: xterm host did not mount for ${terminalId}`);
                await term.whenReady();
                handles.push({ terminalId, term });
              }

              for (let i = 0; i < handles.length; i++) {
                const { terminalId, term } = handles[i]!;
                const marker = markers[i]!;
                const cmd = `printf '${marker}\\n'\r`;
                const sentDeadline = Date.now() + 5000;
                let sent = false;
                while (Date.now() < sentDeadline) {
                  if (sendToTerminal(terminalId, cmd)) { sent = true; break; }
                  await act(() => wait(50));
                }
                if (!sent) return simWorldFailure(`${how} ${direction}: sendToTerminal failed for ${terminalId}`);

                const outDeadline = Date.now() + 8000;
                let text = '';
                while (Date.now() < outDeadline) {
                  await act(() => wait(50));
                  text = readTerminalText(term);
                  if (text.includes(marker)) break;
                }
                const matched = text.includes(marker);
                const otherMarkers = markers.filter((_, j) => j !== i);
                const isolated = otherMarkers.every((other) => !text.includes(other));
                paneOutputs.push({ terminalId, marker, matched, isolated });
                if (!matched) {
                  return simWorldFailure(`${how} ${direction} pane ${i} (${terminalId}) missing output ${marker}: ${JSON.stringify(text.slice(-300))}`);
                }
                if (!isolated) {
                  return simWorldFailure(`${how} ${direction} pane ${i} (${terminalId}) leaked output from another pane`);
                }
              }

              ctx.recorder.event('desktop.terminals.split.real-server', {
                seed: ctx.seed,
                how,
                direction,
                actual,
                paneOutputs,
              });
            } finally {
              await act(() => root.unmount());
              for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else delete (globalThis as unknown as Record<string, unknown>)[key];
              }
              dom.window.close();
            }
          }
        }
        return { ok: true };
      } finally {
        for (const ws of [...activeSockets]) ws.close();
        activeSockets.clear();
        server.stop(true);
        stop.abort();
        await acpDone;
      }
    },
  },
];
