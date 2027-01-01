// TERMINALS-SPLIT-SIMPLY-REST-U1-REST-C1-REST-REMAINING — Real server (runAcpServer + createWsBridge + Bun.serve)
// + real CellShell + real XtermView (Ghostty WASM) + real PreviewTerminal shells across two seeds.
import { desktopButton } from './overview-render.js';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { createWsBridge } from '../../../boot/ws-bridge.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createSession } from '../../../session/index.js';
import { __resetPreviewTapRegistry, findPreviewTerminalsById } from '../../../web-terminal/preview-tap-registry.js';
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

function parsePx(value: string): number {
  return Number.parseInt(value.replace(/px$/, ''), 10);
}

function coversAreaExactly(
  rects: readonly { left: number; top: number; width: number; height: number }[],
  areaW: number,
  areaH: number,
): boolean {
  if (rects.length !== 2) return false;
  if (rects.some((r) => r.left < 0 || r.top < 0 || r.width <= 0 || r.height <= 0 || r.left + r.width > areaW || r.top + r.height > areaH)) {
    return false;
  }
  const [a, b] = rects as [typeof rects[0], typeof rects[0]];
  const overlaps = Math.max(a.left, b.left) < Math.min(a.left + a.width, b.left + b.width)
    && Math.max(a.top, b.top) < Math.min(a.top + a.height, b.top + b.height);
  if (overlaps) return false;
  return a.width * a.height + b.width * b.height === areaW * areaH;
}

const EXPECTED_RECTS = {
  mac: {
    right: [
      { left: 0, top: 0, width: 601, height: 801 },
      { left: 601, top: 0, width: 600, height: 801 },
    ],
    down: [
      { left: 0, top: 0, width: 1201, height: 401 },
      { left: 0, top: 401, width: 1201, height: 400 },
    ],
  },
  linux: {
    right: [
      { left: 0, top: 0, width: 471, height: 601 },
      { left: 471, top: 0, width: 470, height: 601 },
    ],
    down: [
      { left: 0, top: 0, width: 941, height: 301 },
      { left: 0, top: 301, width: 941, height: 300 },
    ],
  },
} as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-C1-REST-REMAINING',
    title: 'Split right and down by key and button on a real server give exact panes with working shell I/O',
    async run(ctx) {
      const mac = ctx.seed % 2 === 1;
      const areaW = mac ? 1201 : 941;
      const areaH = mac ? 801 : 601;
      const userAgent = mac
        ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
        : 'Mozilla/5.0 (X11; Linux x86_64)';
      const deviceDir = join(ctx.universeRoot, `device-seed-${ctx.seed}`);
      await mkdir(deviceDir, { recursive: true });
      await writeFile(join(deviceDir, 'seed.json'), JSON.stringify({ seed: ctx.seed, mac, areaW, areaH }), 'utf8');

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
          return { kind: 'in-process', address: `split-sim-${ctx.seed}://`, close: async () => {} };
        },
      });
      const currentHandler = await accepted;

      const bridge = createWsBridge({ acpOnConnection: currentHandler, hostname: '127.0.0.1', port: 0, trace: () => {} });
      const shellLauncher = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
      const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(req, srv) {
          const url = new URL(req.url);
          if (url.pathname === '/v1/acp') {
            return bridge.tryUpgrade(req, srv as never) ?? new Response('upgrade failed', { status: 400 });
          }
          if (url.pathname === '/v1/desktop/terminal-launchers') {
            return Response.json({ launchers: [shellLauncher] });
          }
          if (url.pathname === '/v1/projects') {
            return Response.json({ projects: [{ id: 'default', primaryFolder: deviceDir }] });
          }
          if (url.pathname === '/v1/desktop/overview') {
            return Response.json({ panes: [] });
          }
          if (url.pathname.endsWith('/ghostty-vt.wasm')) {
            return new Response(wasmBytes, { status: 200, headers: { 'content-type': 'application/wasm' } });
          }
          return Response.json({ items: [], decisions: [], messages: [], projects: [], organs: [] });
        },
        websocket: bridge.websocket as never,
      });

      const baseUrl = `http://127.0.0.1:${server.port}`;
      let completed = 0;
      const total = 4;

      try {
        for (const how of ['button', 'key'] as const) {
          for (const direction of ['right', 'down'] as const) {
            const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
              url: `${baseUrl}/app/chat/`,
              pretendToBeVisual: true,
            });
            Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: mac ? 'MacIntel' : 'Linux x86_64' });
            Object.defineProperty(dom.window.navigator, 'userAgent', { configurable: true, value: userAgent });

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
            install('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
              const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
              if (raw.includes('ghostty-vt.wasm')) {
                return new Response(wasmBytes, { status: 200, headers: { 'content-type': 'application/wasm' } });
              }
              if (raw.startsWith('/')) return originalFetch(`${baseUrl}${raw}`, init);
              return originalFetch(input, init);
            });

            dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof dom.window.HTMLCanvasElement.prototype.getContext;
            Object.defineProperty(dom.window, 'matchMedia', {
              configurable: true,
              value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
            });
            Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => areaW });
            Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => areaH });
            Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 });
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
                  key: `${ctx.seed}-${how}-${direction}`,
                  desktopSpaces: true,
                  navigation: () => 'Sessions',
                  Terminal: RealTerminal,
                }, 'Conversation')));
              });
              await settle();

              const clickButton = async (text: string) => {
                const button = desktopButton(dom.window.document as never, text);
                if (!button) throw new Error(`Missing button ${text}`);
                await act(() => button.click());
              };

              await clickButton('Terminal');
              await settle();

              const area = dom.window.document.querySelector<HTMLElement>('[data-cells]');
              if (!area) return simWorldFailure('missing cell area');
              Object.defineProperty(area, 'clientWidth', { configurable: true, value: areaW });
              Object.defineProperty(area, 'clientHeight', { configurable: true, value: areaH });
              Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 });
              await act(() => { dom.window.dispatchEvent(new dom.window.Event('resize')); });
              await settle();

              const triggerSplit = async (dir: 'right' | 'down', kind: 'button' | 'key' = how) => {
                if (kind === 'button') {
                  await clickButton(dir === 'right' ? 'Split right' : 'Split down');
                } else {
                  const mac = /Mac/i.test(dom.window.navigator.platform || dom.window.navigator.userAgent);
                  const keys = mac
                    ? { key: 'd', metaKey: true, shiftKey: dir === 'down' }
                    : { key: 'd', ctrlKey: true, altKey: true, shiftKey: dir === 'down' };
                  await act(() => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { ...keys, bubbles: true })); });
                }
                await settle();
                // The new place asks what to open; this scene opens a shell in it.
                const shellOption = dom.window.document.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="shell"]');
                if (!shellOption) throw new Error('the new place does not ask what to open');
                await act(() => shellOption.click());
                await settle();
              };

              // First split opens the initial terminal cell; preserve its id & host across the second split.
              await triggerSplit('right');
              const originalSession = area.querySelector<HTMLElement>('[data-cell-kind="terminal"]')?.dataset.cellSession ?? '';
              const original = dom.window.document.querySelector<HTMLElement>('[data-cell-kind="terminal"]')?.dataset.cellSession ?? '';
              const originalHost = dom.window.document.querySelector('[data-cell-kind="terminal"] [data-xterm-host]');
              await triggerSplit(direction);

              const cells = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
              const ids = cells.map((cell) => cell.dataset.cellSession ?? '');
              const rects = cells.map((node) => ({
                left: parsePx(node.style.left),
                top: parsePx(node.style.top),
                width: parsePx(node.style.width),
                height: parsePx(node.style.height),
              }));
              const expectedRects = EXPECTED_RECTS[mac ? 'mac' : 'linux'][direction];
              const actual = cells.map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]);
              const expected = direction === 'right'
                ? (mac
                  ? [['0px', '0px', '601px', '801px'], ['601px', '0px', '600px', '801px']]
                  : [['0px', '0px', '471px', '601px'], ['471px', '0px', '470px', '601px']])
                : (mac
                  ? [['0px', '0px', '1201px', '401px'], ['0px', '401px', '1201px', '400px']]
                  : [['0px', '0px', '941px', '301px'], ['0px', '301px', '941px', '300px']]);
              if (JSON.stringify(actual) !== JSON.stringify(expected)) {
                return simWorldFailure(`${how} ${direction} geometry: ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`);
              }
              const preserved = !!original && ids[0] === original && !!originalHost && cells[0]?.querySelector('[data-xterm-host]') === originalHost;
              const areaExact = coversAreaExactly(rects, areaW, areaH) && JSON.stringify(rects) === JSON.stringify(expectedRects);

              if (!preserved) {
                return simWorldFailure(`${how} ${direction} (seed ${ctx.seed}): original pane not preserved (${original} -> ${ids[0]})`);
              }
              if (ids.length !== 2 || new Set(ids).size !== 2) {
                return simWorldFailure(`${how} ${direction} (seed ${ctx.seed}): expected 2 distinct terminal ids, got ${JSON.stringify(ids)}`);
              }
              if (!areaExact) {
                return simWorldFailure(`${how} ${direction} (seed ${ctx.seed}) geometry: ${JSON.stringify(rects)} expected ${JSON.stringify(expectedRects)}`);
              }

              const sessions = cells.map((cell) => cell.dataset.cellSession ?? '');
              if (!originalSession || sessions.length !== 2 || sessions[0] !== originalSession || !sessions[1] || sessions[1] === originalSession) {
                return simWorldFailure(`${how} ${direction} expected original session and a distinct new session: original=${originalSession}, observed=${JSON.stringify(sessions)}`);
              }
              const states = Object.values({ ...dom.window.localStorage }).flatMap((value) => {
                try { const parsed = JSON.parse(String(value)); return Array.isArray(parsed?.cells) ? parsed.cells : []; } catch { return []; }
              }).filter((cell: { kind?: string }) => cell.kind === 'terminal');
              const launchers = states.map((cell: { launcher?: string | null }) => cell.launcher ?? null);
              if (JSON.stringify(launchers) !== '["shell","shell"]') {
                return simWorldFailure(`${how} ${direction} expected shell launchers in both panes, observed ${JSON.stringify(launchers)}`);
              }

              // Wait for every pane's real XtermView + PTY shell on the real server, then verify I/O in each pane.
              const paneOutputs: Array<{ terminalId: string; marker: string; matched: boolean; isolated: boolean }> = [];
              const markers = cells.map((_, i) => `PANE_OK_${ctx.seed}_${how}_${direction}_${i}`);
              const handles: Array<{ terminalId: string; term: TermHandle }> = [];
              const readTerminalText = (term: TermHandle) => Array.from({ length: term.buffer.active.length }, (_, y) => term.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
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
                const cut = Math.floor(marker.length / 2);
                const cmd = `printf '%s%s\\n' '${marker.slice(0, cut)}' '${marker.slice(cut)}'\r`;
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

              const tick = async (ms = 120) => act(() => wait(ms));
              const readScreens = () => cells.map((cell) => {
                const host = cell.querySelector('[data-xterm-host]') as (HTMLDivElement & {
                  __elanousTerm?: { buffer: { active: { length: number; getLine(y: number): { translateToString(trim: boolean): string } | undefined } } };
                }) | null;
                const term = host?.__elanousTerm;
                return term
                  ? Array.from({ length: term.buffer.active.length }, (_, y) => term.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n')
                  : '';
              });

              const markerA = `PANE-A-${ctx.seed}-${how}-${direction}-42`;
              const markerB = `PANE-B-${ctx.seed}-${how}-${direction}-63`;
              const commands = [`printf '${markerA}\\n'\r`, `printf '${markerB}\\n'\r`];
              const expectedOutput = [markerA, markerB];
              const accepted = ids.map((id, i) => sendToTerminal(id, commands[i] ?? ''));
              let screens = readScreens();
              for (let attempt = 0; attempt < 40 && !expectedOutput.every((text, i) => screens[i]?.includes(text)); attempt++) {
                await tick(100);
                screens = readScreens();
              }

              for (let i = 0; i < handles.length; i++) {
                const text = readTerminalText(handles[i]!.term);
                const leaked = markers.filter((marker, j) => j !== i && text.includes(marker));
                if (leaked.length) return simWorldFailure(`${how} ${direction} pane ${i}: expected only its own output, observed leaked ${JSON.stringify(leaked)}`);
              }

              const livePtys = ids.map((id) => findPreviewTerminalsById(id).filter(({ pt }) => pt.isAlive).length);
              const ioOk = ids.every((id, i) =>
                Boolean(id)
                && accepted[i]
                && livePtys[i] === 1
                && screens[i]?.includes(expectedOutput[i]!)
                && !screens[i]?.includes(expectedOutput[1 - i]!),
              );
              const ok = preserved && ids.length === 2 && new Set(ids).size === 2 && areaExact && ioOk;
              const mainPaneOutputs = ids.map((terminalId, i) => ({
                terminalId,
                marker: expectedOutput[i]!,
                matched: Boolean(screens[i]?.includes(expectedOutput[i]!)),
                isolated: !screens[i]?.includes(expectedOutput[1 - i]!),
              }));

              ctx.recorder.event('desktop.split.real-server', {
                seed: ctx.seed,
                mac,
                how,
                direction,
                ids,
                rects,
                expectedRects,
                areaExact,
                preserved,
                accepted,
                livePtys,
                ioOk,
                ok,
                paneOutputs: mainPaneOutputs,
              });
              ctx.recorder.event('desktop.terminals.split.real-server', {
                seed: ctx.seed,
                how,
                direction,
                actual,
                paneOutputs,
              });

              if (!ok) {
                return simWorldFailure(
                  `${how} ${direction} (seed ${ctx.seed}): ${JSON.stringify({ preserved, areaExact, ioOk, ids, rects, expectedRects, accepted, livePtys, screens })}`,
                );
              }
              completed += 1;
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
        ctx.recorder.event('simkit.metric', { tasks: total, completed, hints: 0, calls: total });
        return { ok: true };
      } finally {
        await server.stop(true);
        stop.abort();
        await acpDone.catch(() => {});
        __resetPreviewTapRegistry();
      }
    },
  },
];
