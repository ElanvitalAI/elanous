// Real CellShell, SplitPanes and XtermView, with a JSDOM display and local ACP server.
import { runAcpServer } from '../../../acp/server.js';
import { parseElanousTermEnvelope } from '../../../acp/elanous-extensions.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createWsBridge } from '../../../boot/ws-bridge.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import { XtermView } from '../../../../apps/pwa/src/components/terminal/TerminalView';
import { runSplitScene } from './terminals-split-simply-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

const serverScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-U1',
  title: 'Split controls create working server-backed terminal panes',
  async run(ctx) {
    const stop = new AbortController();
    let accept!: AcpConnectionHandler;
    let done!: Promise<void>;
    await new Promise<void>((resolve) => {
      done = runAcpServer({ shutdownSignal: stop.signal, extMethodAllowlist: ['terminal/'],
        transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'split-scene://', close: async () => {} }; } });
    });
    const bridge = createWsBridge({ acpOnConnection: accept, hostname: '127.0.0.1', port: 0, trace: () => {} });
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, srv) => bridge.tryUpgrade(req, srv as never) ?? new Response(''), websocket: bridge.websocket as never });
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const daemon = new DaemonClient({ baseUrl, token: '', provider: 'test' } as never);
    const output = new Map<string, string>();
    const client = {
      connectAcp: (options: Parameters<DaemonClient['connectAcp']>[0]) => {
        const connection = daemon.connectAcp(options);
        connection.on('sessionUpdate', (frame) => {
          const update = (frame.params as { update?: { sessionUpdate?: string; content?: { text?: string } } })?.update;
          const envelope = update?.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(update.content?.text ?? '') : null;
          if (envelope?.method === 'terminalOutput') {
            const { terminalId, data } = envelope.payload;
            output.set(terminalId, (output.get(terminalId) ?? '') + data);
          }
        });
        return connection;
      },
    };
    const initial = daemon.connectAcp({});
    try {
      const sessionId = await initial.ready;
      if (!sessionId) throw new Error('server did not create a session');
      return await runSplitScene(ctx, { terminal: XtermView, client: client as never, baseUrl, sessionId,
        verify: async (ids, page, cells) => {
          if (ids.length !== 2 || !ids[0] || !ids[1] || ids[0] === ids[1]) throw new Error('split panes lack distinct terminal IDs');
          for (let i = 0; i < 2; i++) {
            const input = cells[i]!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Terminal input"]');
            if (!input) throw new Error(`missing shipped terminal input ${ids[i]}`);
            const readyEnd = Date.now() + 8_000;
            while (!(output.get(ids[i]!) ?? '') && Date.now() < readyEnd) await Bun.sleep(25);
            if (!(output.get(ids[i]!) ?? '')) throw new Error(`shipped terminal ${ids[i]} did not announce shell readiness`);
            output.set(ids[i]!, '');
            const command = "printf 'SHELL_%s_OK\\n' 731\r";
            await page.act(() => {
              for (const key of command) {
                input.value += key;
                input.dispatchEvent(new page.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: key }));
              }
            });
            const end = Date.now() + 8000;
            while (!(output.get(ids[i]!) ?? '').includes('SHELL_731_OK') && Date.now() < end) await Bun.sleep(25);
            if (!(output.get(ids[i]!) ?? '').includes('SHELL_731_OK')) throw new Error(`shipped terminal ${ids[i]} did not return literal shell output`);
          }
          ctx.recorder.event('desktop.split.server-shells', { count: 2, output: 'SHELL_731_OK' });
        },
      });
    } finally {
      initial.close();
      server.stop(true);
      stop.abort();
      await done;
    }
  },
}];
// TERMINALS-SPLIT-SIMPLY-REST-U1-REST-U1 — Synthetic input for U1 of TERMINALS-SPLIT-SIMPLY at the real CellShell entry point.
import { createRequire } from 'node:module';
import { renderPwa, desktopButton } from './overview-render.js';
import { simWorldFailure } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as {
  createElement: (type: string, props: Record<string, unknown>, ...children: unknown[]) => unknown;
};

type ShellProps = { readonly sessionId: string; readonly terminalId: string };
const FakeShell = ({ terminalId }: ShellProps) => createElement('div', {
  'data-working-shell': terminalId,
  'data-shell-state': 'ready',
}, `shell:${terminalId}`);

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

const syntheticScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-U1',
    title: 'Split right and down by key and button at CellShell entry point fill area with working shells',
    async run(ctx) {
      const mac = ctx.seed % 2 === 1;
      const areaW = ctx.seed % 2 === 1 ? 1201 : 941;
      const areaH = ctx.seed % 2 === 1 ? 801 : 601;
      const userAgent = mac
        ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
        : 'Mozilla/5.0 (X11; Linux x86_64)';

      let completed = 0;
      const total = 4;

      for (const how of ['button', 'key'] as const) {
        for (const direction of ['right', 'down'] as const) {
          const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
          const page = await renderPwa(
            '../../../../apps/pwa/src/components/cells/CellShell.tsx',
            'CellShell',
            () => ({ launchers: [shell] }),
            {
              desktopSpaces: true,
              children: 'Conversation',
              navigation: () => 'Sessions',
              Terminal: FakeShell,
            },
            {
              url: 'http://device/app/chat/',
              userAgent,
              sessionId: `split-u1-${ctx.seed}-${how}-${direction}`,
              acpSend: () => ({}),
            },
          );
          try {
            const clickButton = async (labelOrText: string) => {
              const button = desktopButton(page.doc as never, labelOrText);
              if (!button) throw new Error(`Missing button ${labelOrText}`);
              await page.act(() => button.click());
            };

            await clickButton('Terminal');
            await clickButton('Split right');
            const pickShell = async () => {
              const button = page.doc.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="shell"]');
              if (!button) throw new Error('Missing Shell launcher');
              await page.act(() => button.click());
            };
            await pickShell();

            const area = page.doc.querySelector<HTMLElement>('[data-cells]');
            if (!area) return simWorldFailure('missing cell area');
            Object.defineProperty(area, 'clientWidth', { configurable: true, value: areaW });
            Object.defineProperty(area, 'clientHeight', { configurable: true, value: areaH });
            Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440 });
            await page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });

            if (!mac) {
              // On non-Mac, plain Ctrl+D must reach the shell (EOF) and must NOT split.
              await page.act(() => {
                page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true }));
              });
              const beforeSplit = area.querySelectorAll('[data-cell-kind="terminal"]').length;
              if (beforeSplit !== 1) {
                return simWorldFailure(`Ctrl+D split unexpectedly on non-Mac: ${beforeSplit} panes`);
              }
            }

            if (how === 'button') {
              await clickButton(direction === 'right' ? 'Split right' : 'Split down');
            } else {
              const keys = mac
                ? { key: 'd', metaKey: true, shiftKey: direction === 'down' }
                : { key: 'd', ctrlKey: true, altKey: true, shiftKey: direction === 'down' };
              await page.act(() => {
                page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { ...keys, bubbles: true }));
              });
            }

            await pickShell();
            const cells = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
            const rects = cells.map((node) => ({
              left: parsePx(node.style.left),
              top: parsePx(node.style.top),
              width: parsePx(node.style.width),
              height: parsePx(node.style.height),
            }));
            const expected = direction === 'right'
              ? [
                  { left: 0, top: 0, width: Math.ceil(areaW / 2), height: areaH },
                  { left: Math.ceil(areaW / 2), top: 0, width: Math.floor(areaW / 2), height: areaH },
                ]
              : [
                  { left: 0, top: 0, width: areaW, height: Math.ceil(areaH / 2) },
                  { left: 0, top: Math.ceil(areaH / 2), width: areaW, height: Math.floor(areaH / 2) },
                ];

            const states = Object.values({ ...page.window.localStorage }).flatMap((value) => {
              try {
                const v = JSON.parse(String(value));
                return Array.isArray(v?.cells) ? v.cells : [];
              } catch {
                return [];
              }
            }).filter((c: { kind?: string }) => c.kind === 'terminal');
            const launchers = states.map((c: { launcher?: string | null }) => c.launcher ?? null);
            const sessions = cells.map((node) => node.dataset.cellSession ?? '');
            const shellNodes = [...area.querySelectorAll<HTMLElement>('[data-working-shell]')];
            const workingShells = shellNodes.map((node) => node.dataset.workingShell ?? '');
            const shellReady = workingShells.length === 2
              && new Set(workingShells).size === 2
              && workingShells.every((id) => sessions.includes(id))
              && shellNodes.every((node) => node.dataset.shellState === 'ready');

            ctx.recorder.event('desktop.split.u1', {
              seed: ctx.seed,
              mac,
              how,
              direction,
              area: { width: areaW, height: areaH },
              rects,
              launchers,
              sessions,
              workingShells,
              shellReady,
            });

            if (!coversAreaExactly(rects, areaW, areaH) || JSON.stringify(rects) !== JSON.stringify(expected)) {
              return simWorldFailure(`${how} ${direction}: ${JSON.stringify(rects)} expected ${JSON.stringify(expected)}`);
            }
            if (JSON.stringify(launchers) !== '["shell","shell"]') {
              return simWorldFailure(`${how} ${direction} launchers: ${JSON.stringify(launchers)}`);
            }
            if (!shellReady) {
              return simWorldFailure(`${how} ${direction} shells: ${JSON.stringify({ sessions, workingShells })}`);
            }
            completed += 1;
          } finally {
            await page.close();
          }
        }
      }

      ctx.recorder.event('simkit.metric', {
        tasks: total,
        completed,
        hints: 0,
      });
      return { ok: true };
    },
  },
];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-U1',
  title: 'Split controls fill the area and operate server-backed shells',
  async run(ctx) {
    const synthetic = await syntheticScenarios[0]!.run(ctx);
    if (!synthetic.ok) return synthetic;
    return serverScenarios[0]!.run(ctx);
  },
}];
