// Preserve the earlier ELS and PWA geometry checks, then require the real-server CellShell scene.
// The latter drives real terminal views and PTY shells, rather than treating a fake view as shell evidence.
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createAttachApp } from '../../../els/attach-app.js';
import type { ElsResult } from '../../../els/core.js';
import type { ElsRequest } from '../../../els/server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { renderPwa, desktopButton } from './overview-render.js';
import { simWorldScenarios as realServerScenarios } from './terminals-split-simply-rest-u1-rest-c1-rest-remaining.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (type: string, props: Record<string, unknown>, ...children: unknown[]) => unknown };

type ShellProps = { readonly sessionId: string; readonly terminalId: string };
const FakeShell = ({ terminalId }: ShellProps) => createElement('div', {
  'data-working-shell': terminalId,
  'data-shell-state': 'ready',
}, `shell:${terminalId}`);

async function buttonGeometry(side: 'right' | 'down') {
  const old = globalThis.ResizeObserver;
  let notify = () => {};
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) { notify = () => callback([], this as unknown as ResizeObserver); }
    observe() {} unobserve() {} disconnect() {}
  };
  try {
    const page = await renderPwa('../../../../apps/pwa/src/components/terminal/SplitPanes.sim.tsx', 'SplitPanesSim', () => ({}));
    try {
      const area = page.doc.querySelector<HTMLElement>('[aria-label="런별 터미널 배치"]');
      if (!area) throw new Error('Missing pane area');
      Object.defineProperty(area, 'clientWidth', { configurable: true, value: 1017 });
      Object.defineProperty(area, 'clientHeight', { configurable: true, value: 817 });
      await page.act(() => notify());
      const button = area.querySelector<HTMLButtonElement>(`button[aria-label="Split ${side}"]`);
      if (!button || button.disabled) throw new Error(`Split ${side} button missing or disabled`);
      await page.act(() => button.click());
      return [...area.querySelectorAll<HTMLElement>('[data-pane-position="split-pane"]')].map((el) => [el.style.left, el.style.top, el.style.width, el.style.height]);
    } finally { await page.close(); }
  } finally { globalThis.ResizeObserver = old; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-C1',
  title: 'Keyboard splits and button layouts',
  async run(ctx) {
    const root = join(ctx.universeRoot, `keyboard-split-${ctx.seed}`);
    await mkdir(root, { recursive: true });
    const panes = [{ address: 'w1/t1/p1', workspace: 'name-w1', pane: 'p1', title: 'shell', state: 'idle', cwd: root, tab: 't1' }];
    const requests: ElsRequest[] = [];
    const sizes: string[] = [];
    const typed: string[] = [];
    let made = 0;
    const app = createAttachApp({
      request: async (request): Promise<ElsResult> => {
        requests.push(request);
        if (request.op === 'ls') return { exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes }) };
        if (request.op === 'new') {
          const pane = `ps${++made}`;
          panes.push({ address: `ws/t/${pane}`, workspace: 'els-split', pane, title: 'split', state: 'idle', cwd: root, tab: `t-${pane}` });
          return { exitCode: 0, message: JSON.stringify({ pane }) };
        }
        return { exitCode: 0, message: '' };
      },
      attach: (pane, size) => {
        sizes.push(`${pane} ${size.cols}x${size.rows}`);
        return { input: (bytes) => { typed.push(`${pane}:${bytes}`); }, resize: (cols, rows) => { sizes.push(`${pane} ${cols}x${rows}`); }, scroll: () => {}, detach: () => {} };
      },
      write: () => {}, size: () => ({ cols: 160, rows: 24 }), cwd: root, env: {},
      setInterval: () => 0, clearInterval: () => {}, pollMs: 60_000, chatCommand: ['elanous'],
      memory: { load: () => ({}), save: () => {} },
      splitPolicy: { minCols: 20, minRows: 4, dividerGrab: 1, doubleClickMs: 400, menuCols: 30 },
    });
    const wait = () => new Promise((resolve) => setTimeout(resolve, 20));
    await app.start('p1');
    app.key('\u0002%'); await wait();
    app.key('first');
    app.key('\u0002"'); await wait();
    app.key('second');
    const right = await buttonGeometry('right');
    const down = await buttonGeometry('down');
    const checks = {
      buttonRight: JSON.stringify(right) === JSON.stringify([['8px', '8px', '501px', '801px'], ['509px', '8px', '500px', '801px']]),
      buttonDown: JSON.stringify(down) === JSON.stringify([['8px', '8px', '1001px', '401px'], ['8px', '409px', '1001px', '400px']]),
      twoRequests: requests.filter((one) => one.op === 'new').length === 2,
      rightGeometry: sizes.includes('p1 65x22') && sizes.includes('ps1 65x22'),
      downGeometry: sizes.includes('ps2 65x10'),
      attachedInputs: typed.includes('ps1:first') && typed.includes('ps2:second'),
    };
    ctx.recorder.event('desktop.terminals.els-keyboard-partial', { checks, sizes, typed, right, down });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    if (failed.length) return simWorldFailure(`terminal split failed: ${failed.join(', ')} ${JSON.stringify({ right, down })}`);
    return await realServerScenarios[0]!.run(ctx);
  },
}, {
  id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-C1',
  title: 'Split right and down by key and button fill the area with working shells',
  async run(ctx) {
    for (const how of ['button', 'key'] as const) for (const direction of ['right', 'down'] as const) {
      const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
      const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({ launchers: [shell] }), {
        desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions', Terminal: FakeShell,
      }, { url: 'http://device/app/chat/', sessionId: `split-c1-${ctx.seed}-${how}-${direction}`, acpSend: () => ({}) });
      try {
        const click = async (text: string) => {
          const button = desktopButton(page.doc as never, text);
          if (!button) throw new Error(`Missing button ${text}`);
          await page.act(() => button.click());
        };
        await click('Terminal');
        await click('Split');
        const originalSession = page.doc.querySelector<HTMLElement>('[data-cell-kind="terminal"]')?.dataset.cellSession ?? '';
        const area = page.doc.querySelector<HTMLElement>('[data-cells]');
        if (!area) return simWorldFailure('missing cell area');
        Object.defineProperty(area, 'clientWidth', { configurable: true, value: 1201 });
        Object.defineProperty(area, 'clientHeight', { configurable: true, value: 801 });
        Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440 });
        await page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
        if (how === 'button') await click(direction === 'right' ? 'Split' : 'Split down');
        else {
          const mac = /Mac/i.test(page.window.navigator.platform || page.window.navigator.userAgent);
          const keys = mac ? { key: 'd', metaKey: true, shiftKey: direction === 'down' } : { key: direction === 'right' ? '=' : '-', altKey: true, shiftKey: true };
          await page.act(() => { page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { ...keys, bubbles: true })); });
        }
        const cells = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
        const actual = cells.map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]);
        const expected = direction === 'right'
          ? [['0px', '0px', '601px', '801px'], ['601px', '0px', '600px', '801px']]
          : [['0px', '0px', '1201px', '401px'], ['0px', '401px', '1201px', '400px']];
        const states = Object.values({ ...page.window.localStorage }).flatMap((value) => {
          try { const parsed = JSON.parse(String(value)); return Array.isArray(parsed?.cells) ? parsed.cells : []; } catch { return []; }
        }).filter((cell: { kind?: string }) => cell.kind === 'terminal');
        const launchers = states.map((cell: { launcher?: string | null }) => cell.launcher ?? null);
        const sessions = cells.map((node) => node.dataset.cellSession ?? '');
        const workingShells = [...area.querySelectorAll<HTMLElement>('[data-working-shell]')].map((node) => node.dataset.workingShell ?? '');
        const exactCoverage = JSON.stringify(actual) === JSON.stringify(expected);
        const shellReady = workingShells.length === 2 && new Set(sessions).size === 2
          && workingShells.every((id) => sessions.includes(id))
          && [...area.querySelectorAll<HTMLElement>('[data-working-shell]')].every((node) => node.dataset.shellState === 'ready');
        const originalPanePreserved = originalSession !== '' && sessions.length === 2 && sessions[0] === originalSession && sessions[1] !== '';
        ctx.recorder.event('desktop.split.c1', {
          seed: ctx.seed, how, direction, actual, expected, launchers, sessions, workingShells,
          exactCoverage, originalPanePreserved, shellReady,
        });
        if (!exactCoverage) return simWorldFailure(`${how} ${direction}: ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`);
        if (JSON.stringify(launchers) !== '["shell","shell"]') return simWorldFailure(`${how} ${direction} launchers: ${JSON.stringify(launchers)}`);
        if (!originalPanePreserved) return simWorldFailure(`${how} ${direction} panes: ${JSON.stringify({ originalSession, sessions, states })}`);
        if (!shellReady) return simWorldFailure(`${how} ${direction} shells: ${JSON.stringify({ sessions, workingShells })}`);
      } finally { await page.close(); }
    }
    return { ok: true };
  },
}];
