// TERMINALS-SPLIT-SIMPLY-REST-U1-REST-E1 — U1 directional split in CellShell preserves TERMINALS-SPLIT-SIMPLY layout, state, and key behavior.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { isTerminalKeyInput } from '../../../../apps/pwa/src/components/terminal/TerminalView';
import { renderPwa, desktopButton } from './overview-render.js';
import { readCellState, parseDesktopCellLayout } from '../../../../src/maturity/desktop-cell-layout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (type: string, props: Record<string, unknown>, ...children: unknown[]) => unknown };

const ROOT = join(import.meta.dir, '../../../..');
const policy = parseDesktopCellLayout(parse(readFileSync(join(ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));

type ShellProps = { readonly sessionId: string; readonly terminalId: string };
const FakeShell = ({ terminalId }: ShellProps) => createElement('div', {
  'data-working-shell': terminalId,
  'data-shell-state': 'ready',
}, `shell:${terminalId}`);

const directionalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-E1',
    title: 'U1 directional split in CellShell preserves TERMINALS-SPLIT-SIMPLY layout, state, and key behavior',
    async run(ctx) {
      const deviceRoot = join(ctx.universeRoot, `terminals-u1-e1-${ctx.seed}`);
      await mkdir(deviceRoot, { recursive: true });
      await writeFile(join(deviceRoot, 'device.json'), JSON.stringify({ seed: ctx.seed, desktopSpaces: true }), 'utf8');

      for (const how of ['button', 'key'] as const) {
        for (const direction of ['right', 'down'] as const) {
          const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
          const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({ launchers: [shell] }), {
            desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions', Terminal: FakeShell,
          }, { url: 'http://device/app/chat/', sessionId: `split-u1-e1-${ctx.seed}-${how}-${direction}`, acpSend: () => ({}) });
          try {
            const click = async (text: string) => {
              const button = desktopButton(page.doc as never, text);
              if (!button) throw new Error(`Missing button ${text}`);
              await page.act(() => button.click());
            };
            const pickShell = async () => {
              const cells = page.doc.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]');
              const button = cells[cells.length - 1]?.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="shell"]');
              if (!button) throw new Error('Missing Shell picker in new terminal');
              await page.act(() => button.click());
            };
            await click('Terminal');
            await click('Split right'); // first terminal
            await pickShell();
            const area = page.doc.querySelector<HTMLElement>('[data-cells]');
            if (!area) return simWorldFailure('missing cell area');
            let width = 1201;
            Object.defineProperty(area, 'clientWidth', { configurable: true, get: () => width });
            Object.defineProperty(area, 'clientHeight', { configurable: true, get: () => 801 });
            Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440 });
            const resize = async () => page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
            await resize();

            if (how === 'button') {
              await click(direction === 'right' ? 'Split right' : 'Split down');
            } else {
              const mac = /Mac/i.test(page.window.navigator.platform || page.window.navigator.userAgent);
              const keys = mac
                ? { key: 'd', metaKey: true, shiftKey: direction === 'down' }
                : { key: direction === 'right' ? '=' : '-', altKey: true, shiftKey: true };
              await page.act(() => { page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { ...keys, bubbles: true })); });
            }

            await pickShell();
            const cells = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
            const actual = cells.map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]);
            const expected = direction === 'right'
              ? [['0px', '0px', '601px', '801px'], ['601px', '0px', '600px', '801px']]
              : [['0px', '0px', '1201px', '401px'], ['0px', '401px', '1201px', '400px']];
            const rawStored = Object.values({ ...page.window.localStorage }).find((value) => {
              try { const v = JSON.parse(String(value)); return Array.isArray(v?.cells) && v.cells.some((c: { kind?: string }) => c.kind === 'terminal'); } catch { return false; }
            });
            const parsedStored = rawStored ? JSON.parse(String(rawStored)) : null;
            const launchers = (parsedStored?.cells ?? []).filter((c: { kind?: string }) => c.kind === 'terminal').map((c: { launcher?: string | null }) => c.launcher ?? null);
            const restored = rawStored ? readCellState(String(rawStored), policy, () => 'mint-fallback') : null;
            const splitPreserved = parsedStored?.terminalSplit?.root?.kind === 'split'
              && parsedStored?.terminalSplit?.root?.direction === direction
              && JSON.stringify(restored?.terminalSplit) === JSON.stringify(parsedStored?.terminalSplit);

            const sessions = cells.map((node) => node.dataset.cellSession ?? '');
            const workingShells = [...area.querySelectorAll<HTMLElement>('[data-working-shell]')].map((node) => node.dataset.workingShell ?? '');
            const shellReady = workingShells.length === 2
              && workingShells.every((id) => sessions.includes(id))
              && [...area.querySelectorAll<HTMLElement>('[data-working-shell]')].every((node) => node.dataset.shellState === 'ready');

            ctx.recorder.event('desktop.split.u1_e1', { seed: ctx.seed, how, direction, actual, launchers, splitPreserved, shellReady });

            if (JSON.stringify(actual) !== JSON.stringify(expected)) {
              return simWorldFailure(`${how} ${direction}: ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`);
            }
            if (JSON.stringify(launchers) !== '["shell","shell"]') {
              return simWorldFailure(`${how} ${direction} launchers: ${JSON.stringify(launchers)}`);
            }
            if (!splitPreserved) {
              return simWorldFailure(`${how} ${direction} split state not preserved: ${JSON.stringify(parsedStored?.terminalSplit)}`);
            }
            if (!shellReady) {
              return simWorldFailure(`${how} ${direction} shells: ${JSON.stringify({ sessions, workingShells })}`);
            }

            if (how === 'button' && direction === 'right') {
              // Plain Ctrl+D must not be intercepted by CellShell so it reaches the shell.
              const ctrlD = new page.window.KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true });
              await page.act(() => { page.window.dispatchEvent(ctrlD); });
              const afterCtrlD = area.querySelectorAll('[data-cell-kind="terminal"]').length;
              if (ctrlD.defaultPrevented || afterCtrlD !== 2) {
                return simWorldFailure(`Ctrl+D intercepted: defaultPrevented=${ctrlD.defaultPrevented}, cells=${afterCtrlD}`);
              }

              // Narrow pane refuses another split and keeps the existing two panes intact.
              width = 300;
              await resize();
              await click('Split right');
              const afterNarrow = area.querySelectorAll('[data-cell-kind="terminal"]').length;
              const notice = page.doc.querySelector('[role="status"]')?.textContent ?? '';
              if (afterNarrow !== 2 || !notice.includes('There is not enough room for another pane')) {
                return simWorldFailure(`Narrow pane split not refused: cells=${afterNarrow}, notice=${notice}`);
              }

              // Closing one pane leaves the remaining pane filling the full area.
              width = 1201;
              await resize();
              const closeBtn = area.querySelector<HTMLButtonElement>('button[aria-label="Close cell"]');
              if (!closeBtn) return simWorldFailure('Missing Close cell button');
              await page.act(() => closeBtn.click());
              const afterClose = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')].map((n) => [n.style.left, n.style.top, n.style.width, n.style.height]);
              if (JSON.stringify(afterClose) !== JSON.stringify([['0px', '0px', '1201px', '801px']])) {
                return simWorldFailure(`After close: ${JSON.stringify(afterClose)}`);
              }
            }
          } finally {
            await page.close();
          }
        }
      }
      return { ok: true };
    },
  },
];

const preservationScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-E1',
    title: 'Preserve TERMINALS-SPLIT-SIMPLY grid, resize, close and Windows Ctrl+D when U1 directional split is active',
    async run(ctx) {
      const deviceRoot = join(ctx.universeRoot, `terminals-e1-${ctx.seed}`);
      await mkdir(deviceRoot, { recursive: true });
      const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
      await writeFile(
        join(deviceRoot, 'device.json'),
        JSON.stringify({ platform: 'Win32', width: 1201, height: 801, sidebarWidth: 941, seed: ctx.seed }),
        'utf8',
      );

      const page = await renderPwa(
        '../../../../apps/pwa/src/components/cells/CellShell.tsx',
        'CellShell',
        () => ({ launchers: [shell] }),
        { desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions', Terminal: FakeShell },
        { url: 'http://device/app/chat/', sessionId: `split-e1-${ctx.seed}`, acpSend: () => ({}) },
      );

      try {
        const clickButton = async (text: string) => {
          const button = desktopButton(page.doc as never, text);
          if (!button) throw new Error(`Missing button: ${text}`);
          await page.act(() => button.click());
        };
        const clickSelector = async (selector: string) => {
          const el = page.doc.querySelector<HTMLElement>(selector);
          if (!el) throw new Error(`Missing selector: ${selector}`);
          await page.act(() => el.click());
        };

        const simpleListStart = page.doc.querySelector('[data-el="side.left"]')?.getAttribute('data-side-shown') === 'true';
        const pickShell = async () => {
          const cells = page.doc.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]');
          const button = cells[cells.length - 1]?.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="shell"]');
          if (!button) throw new Error('Missing Shell picker in new terminal');
          await page.act(() => button.click());
        };
        await clickButton('Terminal');
        await clickButton('Split right'); // first terminal
        await pickShell();

        const area = page.doc.querySelector<HTMLElement>('[data-cells]');
        if (!area) return simWorldFailure('missing cell area');
        let width = 1201;
        Object.defineProperty(area, 'clientWidth', { configurable: true, get: () => width });
        Object.defineProperty(area, 'clientHeight', { configurable: true, get: () => 801 });
        Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440, writable: true });
        const resize = async () => page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
        await resize();

        const rects = () =>
          [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')]
            .map((node) => [
              node.style.left,
              node.style.top,
              node.style.width,
              node.style.height,
            ])
            .sort((a, b) => parseInt(a[1]!, 10) - parseInt(b[1]!, 10) || parseInt(a[0]!, 10) - parseInt(b[0]!, 10));

        // U1: directional split right then down
        await clickButton('Split right');
        await pickShell();
        const afterRight = rects();
        await clickButton('Split down');
        await pickShell();
        const afterDown = rects();

        const storedCells = Object.values({ ...page.window.localStorage })
          .flatMap((value) => {
            try {
              const v = JSON.parse(String(value));
              return Array.isArray(v?.cells) ? v.cells : [];
            } catch {
              return [];
            }
          })
          .filter((c: { kind?: string }) => c.kind === 'terminal');
        const storedState = Object.values({ ...page.window.localStorage }).flatMap((value) => {
          try {
            const state = JSON.parse(String(value));
            return state?.terminalSplit?.root ? [state] : [];
          } catch { return []; }
        })[0];
        const directions = new Map<string, string | null>();
        const visit = (node: any, inherited: string | null) => {
          if (node?.kind === 'pane') directions.set(node.id, inherited);
          else if (node?.kind === 'split') {
            visit(node.a, inherited);
            visit(node.b, node.direction);
          }
        };
        visit(storedState?.terminalSplit?.root, null);
        const persistedDirections = storedCells.map((c: { id: string }) => directions.get(c.id) ?? null);
        const workingShells = [...area.querySelectorAll<HTMLElement>('[data-working-shell]')];
        const allShellsReady = workingShells.length === 3 && workingShells.every((n) => n.dataset.shellState === 'ready');

        // C1: grid toggle (⌘⇧G / Alt+Shift+G) overrides split layout while active, then restores split on toggle off
        const toggleGrid = async () =>
          page.act(() => {
            page.window.dispatchEvent(
              new page.window.KeyboardEvent('keydown', { key: 'g', altKey: true, shiftKey: true, bubbles: true }),
            );
          });
        await toggleGrid();
        const inGrid = rects();
        await toggleGrid();
        const afterGridOff = rects();

        // C1: left sidebar open + resize recalculates directional split without gaps
        await clickSelector('[data-el="desktop.side.left.toggle"]');
        const listOpened = page.doc.querySelector('[data-el="side.left"]')?.getAttribute('data-side-shown') === 'true';
        width = 941;
        await resize();
        const afterSidebarResize = rects();

        // C1 + E1: closing split leaves restores area coverage cleanly
        const closeLastCell = async () => {
          const cells = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
          const target = cells[cells.length - 1];
          const closeBtn = target?.querySelector<HTMLButtonElement>('button[aria-label="Close cell"]');
          if (!closeBtn) throw new Error('Missing Close cell button');
          await page.act(() => closeBtn.click());
        };
        await closeLastCell();
        const afterCloseOne = rects();
        await closeLastCell();
        const afterCloseTwo = rects();

        // C1: Windows Ctrl+D (\x04) routes to input-key without splitting
        const eotRoute = isTerminalKeyInput('\x04') ? 'input-key' : 'input-text';

        const checks = {
          startsInSimpleView: simpleListStart === false,
          u1SplitRight:
            JSON.stringify(afterRight) ===
            JSON.stringify([['0px', '0px', '601px', '801px'], ['601px', '0px', '600px', '801px']]),
          u1SplitDown:
            JSON.stringify(afterDown) ===
            JSON.stringify([
              ['0px', '0px', '601px', '801px'],
              ['601px', '0px', '600px', '401px'],
              ['601px', '401px', '600px', '400px'],
            ]),
          u1PersistedSplitDirections: JSON.stringify(persistedDirections) === JSON.stringify([null, 'right', 'down']),
          u1AllShellsReady: allShellsReady,
          c1GridTogglePreserved:
            JSON.stringify(inGrid) ===
            JSON.stringify([
              ['0px', '0px', '601px', '401px'],
              ['601px', '0px', '600px', '401px'],
              ['0px', '401px', '1201px', '400px'],
            ]),
          c1GridToggleRestoresSplit: JSON.stringify(afterGridOff) === JSON.stringify(afterDown),
          c1SidebarResizePreserved:
            listOpened === true &&
            JSON.stringify(afterSidebarResize) ===
              JSON.stringify([
                ['0px', '0px', '471px', '801px'],
                ['471px', '0px', '470px', '401px'],
                ['471px', '401px', '470px', '400px'],
              ]),
          c1CloseRestoresCoverage:
            JSON.stringify(afterCloseOne) ===
              JSON.stringify([['0px', '0px', '471px', '801px'], ['471px', '0px', '470px', '801px']]) &&
            JSON.stringify(afterCloseTwo) === JSON.stringify([['0px', '0px', '941px', '801px']]),
          c1WindowsCtrlDEot: eotRoute === 'input-key',
        };

        const totalChecks = Object.keys(checks).length;
        const passedChecks = Object.values(checks).filter(Boolean).length;
        ctx.recorder.event('desktop.terminals.split-e1', {
          seed: ctx.seed,
          afterRight,
          afterDown,
          inGrid,
          afterSidebarResize,
          afterCloseOne,
          afterCloseTwo,
          eotRoute,
          checks,
        });
        ctx.recorder.event('simkit.metric', { tasks: totalChecks, completed: passedChecks, hints: 0, calls: totalChecks });

        const failed = Object.entries(checks)
          .filter(([, ok]) => !ok)
          .map(([name]) => name);
        return failed.length
          ? simWorldFailure(`TERMINALS-SPLIT-SIMPLY-REST-U1-REST-E1 failed: ${failed.join(', ')}`, JSON.stringify({ checks }))
          : { ok: true };
      } finally {
        await page.close();
      }
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY-REST-U1-REST-E1',
  title: 'Directional split and existing terminal behavior are preserved',
  async run(ctx) {
    const directional = await directionalScenarios[0]!.run(ctx);
    if (!directional.ok) return directional;
    return preservationScenarios[0]!.run(ctx);
  },
}];
