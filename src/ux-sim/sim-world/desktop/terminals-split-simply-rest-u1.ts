// U1: the real CellShell controls and layout run against a fake daemon and a fake shell view.
import { createRequire } from 'node:module';
import { renderPwa, desktopButton } from './overview-render.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (type: string, props: Record<string, unknown>, ...children: unknown[]) => unknown };
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type ShellProps = { readonly sessionId: string; readonly terminalId: string };
const FakeShell = ({ terminalId }: ShellProps) => createElement('div', {
  'data-working-shell': terminalId,
  'data-shell-state': 'ready',
}, `shell:${terminalId}`);

export async function runSplitScene(ctx: Parameters<SimWorldScenario['run']>[0], options?: { terminal: unknown; client: { connectAcp: (...args: never[]) => unknown }; baseUrl: string; sessionId: string; verify: (ids: string[], page: import('./overview-render.js').RenderedPage, cells: HTMLElement[]) => Promise<void> }) {
    for (const how of ['button', 'key'] as const) for (const direction of ['right', 'down'] as const) {
      const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
      const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({ launchers: [shell] }), {
        desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions', Terminal: options?.terminal ?? FakeShell,
      }, { url: 'http://device/app/chat/', sessionId: options?.sessionId ?? `split-scene-${ctx.seed}`, acpSend: () => ({}), ...(options ? { terminalClient: options.client, terminalBaseUrl: options.baseUrl } : {}) });
      try {
        const click = async (text: string) => {
          const button = desktopButton(page.doc as never, text);
          if (!button) throw new Error(`Missing button ${text}`);
          await page.act(() => button.click());
        };
        await click('Terminal');
        await click('Split right'); // first terminal
        const pickShell = async () => {
          const button = page.doc.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="shell"]');
          if (!button) throw new Error('Missing Shell launcher');
          await page.act(() => button.click());
        };
        await pickShell();
        const area = page.doc.querySelector<HTMLElement>('[data-cells]');
        if (!area) return simWorldFailure('missing cell area');
        Object.defineProperty(area, 'clientWidth', { configurable: true, value: 1201 });
        Object.defineProperty(area, 'clientHeight', { configurable: true, value: 801 });
        Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440 });
        await page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
        if (how === 'button') await click(direction === 'right' ? 'Split right' : 'Split down');
        else {
          const mac = /Mac/i.test(page.window.navigator.platform || page.window.navigator.userAgent);
          const keys = mac ? { key: 'd', metaKey: true, shiftKey: direction === 'down' } : { key: direction === 'right' ? '=' : '-', altKey: true, shiftKey: true };
          await page.act(() => { page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { ...keys, bubbles: true })); });
        }
        await pickShell();
        const cells = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
        const actual = cells.map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]);
        const expected = direction === 'right' ? [['0px','0px','601px','801px'],['601px','0px','600px','801px']] : [['0px','0px','1201px','401px'],['0px','401px','1201px','400px']];
        const states = Object.values({ ...page.window.localStorage }).flatMap((value) => {
          try { const v = JSON.parse(String(value)); return Array.isArray(v?.cells) ? v.cells : []; } catch { return []; }
        }).filter((c: { kind?: string }) => c.kind === 'terminal');
        const launchers = states.map((c: { launcher?: string | null }) => c.launcher ?? null);
        const sessions = cells.map((node) => node.dataset.cellSession ?? '');
        const paneIds = cells.map((node) => node.dataset.terminalPaneId ?? '');
        const workingShells = [...area.querySelectorAll<HTMLElement>('[data-working-shell]')].map((node) => node.dataset.workingShell ?? '');
        // Identity is observable at the real CellShell boundary: two views of one ID are not two shells.
        const paneIdentityReady = paneIds.length === 2 && JSON.stringify(paneIds) === JSON.stringify(sessions);
        const shellReady = sessions.length === 2 && sessions.every(Boolean) && new Set(sessions).size === 2
          && JSON.stringify(workingShells) === JSON.stringify(sessions)
          && [...area.querySelectorAll<HTMLElement>('[data-working-shell]')].every((node) => node.dataset.shellState === 'ready');
        ctx.recorder.event('desktop.split.direction', { seed: ctx.seed, how, direction, actual, launchers, sessions, paneIds, paneIdentityReady, workingShells, shellReady });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`${how} ${direction}: ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`);
        if (JSON.stringify(launchers) !== '["shell","shell"]') return simWorldFailure(`${how} ${direction} launchers: ${JSON.stringify(launchers)}`);
        if (!paneIdentityReady) return simWorldFailure(`${how} ${direction} pane identity: ${JSON.stringify({ paneIds, sessions })}`);
        if (!options && !shellReady) return simWorldFailure(`${how} ${direction} shells: ${JSON.stringify({ sessions, workingShells })}`);
        if (options) await options.verify(sessions, page, cells);
      } finally { await page.close(); }
    }
    return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY-REST-U1',
  title: 'Split controls preserve direction and fill the terminal area with two fake shell views',
  run: runSplitScene,
}];
