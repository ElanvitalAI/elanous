import { readFileSync } from 'node:fs';
import { renderPwa, desktopButton } from './overview-render.js';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';
import * as layout from '../../../../src/maturity/desktop-cell-layout.js';
import type { CellKind, CellState, TerminalSplitNode } from '../../../../src/maturity/desktop-cell-layout.js';
const { cellLayout, canSplitTerminalPane, defaultCellState, parseDesktopCellLayout, readCellState, terminalSplitRects,
  splitTerminalTree, removeTerminalTree, terminalsBeside, terminalSplitLeaves, writeCellState } = layout;
import { paneKeyAction } from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';
import { mkdirSync } from 'node:fs';
import { runAcpServer } from '../../../acp/server.js';
import { parseElanousTermEnvelope } from '../../../acp/elanous-extensions.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createWsBridge } from '../../../boot/ws-bridge.js';
import { PreviewTerminal } from '../../../preview/terminal.js';
import { unregisterPreviewTerminalForWebTap } from '../../../web-terminal/preview-tap-registry.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { XtermView } from '../../../../apps/pwa/src/components/terminal/TerminalView.js';
import type { RenderedPage } from './overview-render.js';
import { loadGhosttyRuntime } from '../../../../apps/pwa/src/components/terminal/ghostty/core.js';

const directionOf = (action: ReturnType<typeof paneKeyAction>): string | null => (action && 'direction' in action ? action.direction : null);

const ROOT = join(import.meta.dir, '../../../..');
const policy = parseDesktopCellLayout(parse(readFileSync(join(ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));

const mint = (prefix: string) => {
  let n = 0;
  return (_kind: CellKind) => `${prefix}${++n}`;
};

const areaIsExact = (rects: readonly { x: number; y: number; w: number; h: number }[], width: number, height: number): boolean => {
  if (rects.length === 0 || rects.some((r) => r.x < 0 || r.y < 0 || r.w <= 0 || r.h <= 0 || r.x + r.w > width || r.y + r.h > height)) return false;
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i]!;
    for (let j = i + 1; j < rects.length; j++) {
      const b = rects[j]!;
      if (Math.max(a.x, b.x) < Math.min(a.x + a.w, b.x + b.w) && Math.max(a.y, b.y) < Math.min(a.y + a.h, b.y + b.h)) return false;
    }
  }
  return rects.reduce((sum, r) => sum + r.w * r.h, 0) === width * height;
};

const stateFor = (root: TerminalSplitNode, ids: readonly string[]): CellState => {
  const cells = ids.map((id) => ({ id, kind: 'terminal' as const, terminalId: `terminal-${id}`, launcher: 'shell' }));
  return { ...defaultCellState(policy, mint('default-')), cells, focus: ids.at(-1) ?? null, companion: null, stripTop: [], view: 'focus', sizes: { focusRatio: null, driverRatio: null }, driving: null, terminalSplit: { root, focus: ids.at(-1) ?? ids[0] ?? null } };
};

export async function checkServerShells(ctx: Parameters<SimWorldScenario['run']>[0]) {
  const deviceRoot = join(ctx.universeRoot, `split-server-${ctx.seed}`);
  mkdirSync(deviceRoot, { recursive: true });
  const keys = ['ELANOUS_SESSION_ROOT', 'ELANOUS_STATE_DIR', 'ELANOUS_SKIP_LOGIN_ENV'] as const;
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.ELANOUS_SESSION_ROOT = join(deviceRoot, 'sessions');
  process.env.ELANOUS_STATE_DIR = join(deviceRoot, 'state');
  process.env.ELANOUS_SKIP_LOGIN_ENV = '1';
  const terminals: PreviewTerminal[] = [];
  const stop = new AbortController();
  let done: Promise<void> | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let initial: ReturnType<DaemonClient['connectAcp']> | undefined;
  try {
    const oldFetch = globalThis.fetch;
    try {
      const wasm = readFileSync(join(ROOT, 'apps/pwa/public/libghostty/ghostty-vt.wasm'));
      globalThis.fetch = (async () => new Response(wasm, { headers: { 'content-type': 'application/wasm' } })) as unknown as typeof fetch;
      await loadGhosttyRuntime();
    } finally { globalThis.fetch = oldFetch; }
    let accept!: AcpConnectionHandler;
    await new Promise<void>((resolve) => {
      done = runAcpServer({ shutdownSignal: stop.signal, extMethodAllowlist: ['terminal/'],
        createWebTerminal: (options) => {
          const terminal = new PreviewTerminal({ ...options, cwd: deviceRoot, shell: '/usr/bin/env',
            shellArgs: ['-i', `HOME=${deviceRoot}`, 'PATH=/usr/bin:/bin', 'TERM=xterm-256color', '/bin/sh'], useRegistry: true });
          terminals.push(terminal);
          return terminal;
        },
        transportFactory: async (handler) => { accept = handler; resolve(); return { kind: 'in-process', address: 'scene', close: async () => {} }; } });
    });
    const bridge = createWsBridge({ acpOnConnection: accept, hostname: '127.0.0.1', port: 0, trace: () => {} });
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, srv) => bridge.tryUpgrade(req, srv as never) ?? new Response(''), websocket: bridge.websocket as never });
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const daemon = new DaemonClient({ baseUrl, token: '', provider: 'test' } as never);
    const output = new Map<string, string>();
    const windowsInput = { terminalId: '', eot: false };
    const client = {
      connectAcp: (options: Parameters<DaemonClient['connectAcp']>[0]) => {
        const connection = daemon.connectAcp(options);
        const send = connection.send.bind(connection);
        connection.send = (method, params) => {
          const input = params as { terminalId?: unknown; data?: unknown } | undefined;
          if (method === 'terminal/input' && input?.terminalId === windowsInput.terminalId && input?.data === '\x04') windowsInput.eot = true;
          return send(method, params);
        };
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
    initial = daemon.connectAcp({});
    const sessionId = await initial.ready;
    if (!sessionId) throw new Error('server did not create a session');
    const verify = async (ids: string[], page: RenderedPage, cells: HTMLElement[]) => {
        if (ids.length !== 2 || !ids[0] || !ids[1] || ids[0] === ids[1]) throw new Error('split panes lack distinct shells');
        for (let i = 0; i < 2; i++) {
          const input = cells[i]!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Terminal input"]');
          if (!input) throw new Error('missing terminal input');
          output.set(ids[i]!, '');
          await page.act(() => {
            for (const key of "printf 'SHELL_%s_OK\\n' 731\r") {
              input.value += key;
              input.dispatchEvent(new page.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: key }));
            }
          });
          const end = Date.now() + 8000;
          while (!(output.get(ids[i]!) ?? '').includes('SHELL_731_OK') && Date.now() < end) await Bun.sleep(25);
          if (!(output.get(ids[i]!) ?? '').includes('SHELL_731_OK')) throw new Error(`terminal ${ids[i]} did not return shell output`);
        }
        ctx.recorder.event('desktop.terminals-split-simply.server-shells', { count: 2, output: 'SHELL_731_OK' });
    };
    for (const how of ['button', 'key'] as const) for (const direction of ['right', 'down'] as const) {
      const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
      const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({ launchers: [shell] }), {
        desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions', Terminal: XtermView,
      }, { url: 'http://device/app/chat/', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', sessionId, terminalClient: client as never, terminalBaseUrl: baseUrl });
      try {
        const click = async (text: string) => {
          const button = desktopButton(page.doc as never, text);
          if (!button) throw new Error(`Missing button ${text}`);
          await page.act(() => button.click());
        };
        // A new pane asks which program it starts.
        const pickShell = async () => {
          const button = page.doc.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="shell"]');
          if (!button) throw new Error('Missing Shell launcher');
          await page.act(() => button.click());
        };
        await click('Terminal');
        await click('Split right');
        await pickShell();
        const area = page.doc.querySelector<HTMLElement>('[data-cells]');
        if (!area) throw new Error('Missing terminal area');
        let width = 1201;
        Object.defineProperty(area, 'clientWidth', { configurable: true, get: () => width });
        Object.defineProperty(area, 'clientHeight', { configurable: true, value: 801 });
        Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440 });
        await page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
        if (how === 'button') await click(direction === 'right' ? 'Split right' : 'Split down');
        else await page.act(() => { page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', {
          key: 'd', ctrlKey: true, altKey: true, shiftKey: direction === 'down', bubbles: true,
        })); });
        await pickShell();
        const deadline = Date.now() + 8000;
        while (!page.doc.querySelector('[data-cell-focused] textarea[aria-label="Terminal input"]') && Date.now() < deadline) await page.act(() => Bun.sleep(25));
        const chosen = area.querySelector<HTMLElement>('[data-cell-focused]');
        const chosenInput = chosen?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Terminal input"]');
        if (!chosenInput || page.doc.activeElement !== chosenInput) throw new Error('selected shell did not receive keyboard focus');
        const chosenId = chosen?.dataset.cellSession;
        if (!chosenId) throw new Error('selected shell id missing');
        await page.act(() => {
          for (const key of "printf 'FOCUS_%s_OK\\n' 839\r") {
            chosenInput.value += key;
            chosenInput.dispatchEvent(new page.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: key }));
          }
        });
        while (!(output.get(chosenId) ?? '').includes('FOCUS_839_OK') && Date.now() < deadline) await Bun.sleep(25);
        if (!(output.get(chosenId) ?? '').includes('FOCUS_839_OK')) throw new Error('selected shell did not execute typed command');
        ctx.recorder.event('desktop.terminal-selected-focus', { commandOutput: 'FOCUS_839_OK', focused: true });
        const cells = [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
        const rects = cells.map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]);
        const expected = direction === 'right' ? [['0px', '0px', '601px', '801px'], ['601px', '0px', '600px', '801px']]
          : [['0px', '0px', '1201px', '401px'], ['0px', '401px', '1201px', '400px']];
        if (JSON.stringify(rects) !== JSON.stringify(expected)) throw new Error(`${how} ${direction} geometry ${JSON.stringify(rects)}`);
        const ids = cells.map((node) => node.dataset.cellSession ?? '');
        await verify(ids, page, cells);
        ctx.recorder.event('desktop.terminals-split-simply.shipped-split', { how, direction, rects, count: ids.length });
        if (how === 'key' && direction === 'down') {
          const input = cells[0]!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Terminal input"]');
          const host = cells[0]!.querySelector<HTMLElement & { __elanousTerm?: { whenReady(): Promise<void> } }>('[data-xterm-host]');
          if (!input || !host?.__elanousTerm) throw new Error('missing Windows terminal input');
          await host.__elanousTerm.whenReady();
          const send = async (text: string) => page.act(() => {
            for (const key of text) {
              input.value += key;
              input.dispatchEvent(new page.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: key }));
            }
          });
          const waitFor = async (marker: string) => {
            const deadline = Date.now() + 8000;
            while (!(output.get(ids[0]!) ?? '').includes(marker) && Date.now() < deadline) await Bun.sleep(25);
            if (!(output.get(ids[0]!) ?? '').includes(marker)) throw new Error(`Windows shell missing ${marker}`);
          };
          windowsInput.terminalId = ids[0]!;
          windowsInput.eot = false;
          output.set(ids[0]!, '');
          await send("printf 'EOF_READY_%s\\n' 462; IFS= read -r line || printf 'EOF_FINISHED_%s\\n' 563\r");
          await waitFor('EOF_READY_462');
          const ctrlD = new page.window.KeyboardEvent('keydown', { key: 'd', code: 'KeyD', ctrlKey: true, bubbles: true, cancelable: true });
          await page.act(() => { input.dispatchEvent(ctrlD); });
          await waitFor('EOF_FINISHED_563');
          if (!windowsInput.eot) throw new Error('Windows Ctrl+D did not send EOT to the shell');
          if (area.querySelectorAll('[data-cell-kind="terminal"]').length !== 2) throw new Error('Windows Ctrl+D split a pane');
          ctx.recorder.event('desktop.terminals-split-simply.windows-eof', { ready: 'EOF_READY_462', ended: 'EOF_FINISHED_563', panes: 2 });
        }
        if (how === 'button' && direction === 'right') {
          const observedRects = () => [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')].map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]);
          const requireRects = (name: string, expectedRects: string[][]) => {
            const actual = observedRects();
            if (JSON.stringify(actual) !== JSON.stringify(expectedRects)) throw new Error(`${name} geometry ${JSON.stringify(actual)}`);
          };
          width = 941;
          await page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
          const resized = [['0px', '0px', '471px', '801px'], ['471px', '0px', '470px', '801px']];
          requireRects('resize', resized);
          const list = page.doc.querySelector<HTMLButtonElement>('[data-el="desktop.side.left.toggle"]');
          if (!list) throw new Error('missing terminal list control');
          const sidebar = page.doc.querySelector('[data-el="side.left"]');
          if (sidebar?.getAttribute('data-side-shown') === 'true') await page.act(() => list.click());
          await page.act(() => list.click());
          if (sidebar?.getAttribute('data-side-shown') !== 'true' || sidebar.getAttribute('data-desktop-list') !== 'session-tree') throw new Error(`terminal list did not open: ${sidebar?.outerHTML.slice(0, 300)}`);
          requireRects('terminal list', resized);
          const close = area.querySelector<HTMLButtonElement>('[data-cell-kind="terminal"] button[aria-label="Close cell"]');
          if (!close) throw new Error('missing close cell control');
          await page.act(() => close.click());
          requireRects('close pane', [['0px', '0px', '941px', '801px']]);
          ctx.recorder.event('desktop.terminals-split-simply.window-layout', { resized: true, list: true, closed: true });
        }
      } finally { await page.close(); }
    }
    return { ok: true } as const;
  } finally {
    try {
      initial?.close();
      for (const terminal of terminals) { unregisterPreviewTerminalForWebTap(terminal); terminal.stop(); }
      server?.stop(true);
      stop.abort();
      if (done) await done;
    } finally {
      for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY',
  title: 'Terminal mode uses a real split tree, fills the area, remembers it, and leaves Ctrl+D for the shell',
  async run(ctx) {
    const serverShells = await checkServerShells(ctx);
    if (!serverShells.ok) return serverShells;
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5'];
    let root: TerminalSplitNode = { kind: 'pane', id: ids[0]! };
    root = splitTerminalTree(root, 'p1', 'right', 'p2');
    root = splitTerminalTree(root, 'p2', 'down', 'p3');
    root = splitTerminalTree(root, 'p3', 'right', 'p4');
    root = splitTerminalTree(root, 'p1', 'down', 'p5');
    const state = stateFor(root, ids);
    const checks: Array<[string, boolean]> = [];
    for (const [width, height] of [[1200, 800], [941, 601]] as const) {
      const direct = terminalSplitRects(root, width, height);
      const placed = cellLayout(policy, state, width, height, { sidebar: false }).slots.filter((slot) => ids.includes(slot.id));
      checks.push([`tree covers ${width}x${height}`, areaIsExact(direct, width, height)]);
      checks.push([`cellLayout covers ${width}x${height}`, areaIsExact(placed, width, height)]);
    }
    const restored = readCellState(writeCellState(state), policy, mint('restored-'));
    checks.push(['state round trip keeps the split tree', JSON.stringify(restored.terminalSplit) === JSON.stringify(state.terminalSplit)]);
    const closed = removeTerminalTree(root, 'p3');
    checks.push(['closing a pane leaves a covering neighbour tree', !!closed && areaIsExact(terminalSplitRects(closed, 941, 601), 941, 601) && !terminalSplitRects(closed, 941, 601).some((r) => r.id === 'p3')]);
    checks.push(['mac split keys reach the right and down actions', directionOf(paneKeyAction({ key: 'd', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, true)) === 'right' && directionOf(paneKeyAction({ key: 'd', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }, true)) === 'down']);
    checks.push(['Ctrl keyboard split keys use Ctrl+Alt', directionOf(paneKeyAction({ key: 'd', metaKey: false, ctrlKey: true, altKey: true, shiftKey: false }, false)) === 'right' && directionOf(paneKeyAction({ key: 'd', metaKey: false, ctrlKey: true, altKey: true, shiftKey: true }, false)) === 'down']);
    checks.push(['plain Ctrl+D reaches the shell', paneKeyAction({ key: 'd', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, false) === null]);
    checks.push(['narrow pane refuses another split', !canSplitTerminalPane(root, 'p4', 'right', 300, 200, policy.terminalSplit)]);
    checks.push(['older Windows aliases remain', paneKeyAction({ key: 't', metaKey: false, ctrlKey: false, altKey: true, shiftKey: true }, false)?.kind === 'new' && paneKeyAction({ key: 'ArrowLeft', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false }, false)?.kind === 'focus']);
    const extra = { id: 'other', kind: 'terminal' as const, terminalId: 'terminal-other', launcher: 'shell' };
    const beside = { ...state, cells: [...state.cells, extra] };
    const slotsOf = (focus: string) => cellLayout(policy, { ...beside, focus }, 1200, 800, { sidebar: false }).slots;
    const large = slotsOf('other').find((slot) => slot.role === 'focus');
    checks.push(['a terminal outside the split opens large, and a split pane brings the split back', large?.id === 'other' && slotsOf('p2').length === ids.length && slotsOf('p2').every((slot) => ids.includes(slot.id))]);
    // Terminals opened with «+» (no split asked): they stand beside each other at full height, no flat preview with an empty space under it.
    const plain = (count: number, extraCells: CellState['cells'] = []): CellState => ({ ...stateFor({ kind: 'pane', id: 'p1' }, ids.slice(0, count)), terminalSplit: undefined, cells: [...ids.slice(0, count).map((id) => ({ id, kind: 'terminal' as const, terminalId: `terminal-${id}`, launcher: 'shell' })), ...extraCells] });
    const drawn = (state: CellState, width: number, height: number) => cellLayout(policy, state, width, height, { sidebar: false });
    const two = drawn(terminalsBeside(plain(2), policy, 1200, 800), 1200, 800);
    checks.push(['before: the second of two plain terminals was a small preview', drawn(plain(2), 1200, 800).strip?.items[0]?.mode === 'mini']);
    checks.push(['two plain terminals fill the area at full height', two.strip === null && two.slots.length === 2 && areaIsExact(two.slots, 1200, 800) && two.slots.every((slot) => slot.h === 800)]);
    const five = terminalsBeside(plain(5), policy, 2560, 1400);
    checks.push(['five plain terminals fill a wide window', drawn(five, 2560, 1400).slots.length === 5 && areaIsExact(drawn(five, 2560, 1400).slots, 2560, 1400)]);
    checks.push(['nothing to do the second time', terminalsBeside(five, policy, 2560, 1400) === five]);
    checks.push(['a window without room keeps the small preview', terminalsBeside(plain(2), policy, 300, 200).terminalSplit === undefined]);
    const placesFor = (focus: string) => JSON.stringify(drawn({ ...five, focus }, 1270, 700).slots.map((slot) => [slot.id, slot.x, slot.y, slot.w, slot.h]));
    checks.push(['a click on any terminal moves none of them', ids.every((id) => placesFor(id) === placesFor('p1'))]);
    const dragged = { ...plain(3), terminalSplit: { root: { kind: 'split' as const, direction: 'right' as const, ratio: 0.7, a: { kind: 'pane' as const, id: 'p2' }, b: { kind: 'pane' as const, id: 'p1' } }, focus: 'p1' } };
    const third = terminalsBeside(dragged, policy, 1600, 900).terminalSplit?.root;
    checks.push(['panes that stand keep their share when one more opens', third?.kind === 'split' && third.ratio === 0.7 && terminalSplitLeaves(third).length === 3]);
    const gone = terminalsBeside({ ...dragged, cells: dragged.cells.filter((cell) => cell.id !== 'p2') }, policy, 1600, 900);
    checks.push(['a pane whose terminal is gone leaves no hole', areaIsExact(drawn(gone, 1600, 900).slots, 1600, 900) && terminalSplitLeaves(gone.terminalSplit!.root).join() === 'p1,p3']);
    for (const [name, ok] of checks) ctx.recorder.event('desktop.terminals-split-simply.check', { name, ok });
    // Exercise the actual desktop entry and controls in an isolated browser. Only
    // the browser events and the external daemon are synthetic.
    for (const how of ['button', 'key'] as const) {
      for (const direction of ['right', 'down'] as const) {
        const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
        const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({ launchers: [shell] }), {
          desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions',
        }, { url: 'http://device/app/chat/', sessionId: `split-${ctx.seed}-${how}-${direction}`, acpSend: () => ({}) });
        try {
          const click = async (text: string) => {
            const button = desktopButton(page.doc as never, text);
            if (!button) throw new Error(`Missing ${text} button`);
            await page.act(() => button.click());
          };
          await click('Terminal');
          await click('Split right');
          const area = page.doc.querySelector<HTMLElement>('[data-cells]');
          if (!area) throw new Error('Missing terminal area');
          let width = 1201;
          Object.defineProperty(area, 'clientWidth', { configurable: true, get: () => width });
          Object.defineProperty(area, 'clientHeight', { configurable: true, get: () => 801 });
          Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: 1440 });
          const resize = async () => page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
          await resize();
          if (how === 'button') await click(direction === 'right' ? 'Split right' : 'Split down');
          else await page.act(() => {
            page.window.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'd', ctrlKey: true, altKey: true, shiftKey: direction === 'down', bubbles: true }));
          });
          const cells = () => [...area.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
          const rects = () => cells().map((node) => ({ x: parseInt(node.style.left, 10), y: parseInt(node.style.top, 10), w: parseInt(node.style.width, 10), h: parseInt(node.style.height, 10) }));
          const positions = rects();
          const expected = direction === 'right'
            ? [{ x: 0, y: 0, w: 601, h: 801 }, { x: 601, y: 0, w: 600, h: 801 }]
            : [{ x: 0, y: 0, w: 1201, h: 401 }, { x: 0, y: 401, w: 1201, h: 400 }];
          checks.push([`${how} ${direction} the new place asks what to open`, cells().length === 2 && cells().every((cell) => cell.querySelector('[data-terminal-launcher-option="shell"]') !== null)]);
          checks.push([`${how} ${direction} shipped split`, JSON.stringify(positions) === JSON.stringify(expected)]);
          width = 941;
          await resize();
          checks.push([`${how} ${direction} resize covers area`, cells().length === 2 && areaIsExact(rects(), 941, 801)]);
          const toggle = page.doc.querySelector<HTMLButtonElement>('[data-el="desktop.side.left.toggle"]');
          if (!toggle) throw new Error('Missing terminal list toggle');
          await page.act(() => toggle.click());
          checks.push([`${how} ${direction} list covers area`, page.doc.querySelector('[data-el="side.left"]')?.getAttribute('data-side-shown') === 'true' && cells().length === 2 && areaIsExact(rects(), 941, 801)]);
          width = 200;
          await resize();
          const countBefore = cells().length;
          await click('Split right');
          checks.push([`${how} ${direction} narrow refusal`, countBefore === 2 && cells().length === countBefore && (page.doc.body.textContent?.includes('There is not enough room for another pane') ?? false)]);
          width = 941;
          await resize();
          const close = cells()[0]?.querySelector<HTMLButtonElement>('button[aria-label="Close cell"]');
          if (!close) throw new Error('Missing close cell button');
          await page.act(() => close.click());
          checks.push([`${how} ${direction} close covers area`, cells().length === 1 && areaIsExact(rects(), 941, 801)]);
        } finally { await page.close(); }
      }
    }
    const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
    if (failed.length) return { ok: false, diff: failed.join('; '), reason: failed.join('; ') };

    // Exercise the shipped control and notice rather than just the split feasibility helper.
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions',
    }, { sessionId: `split-narrow-${ctx.seed}`, url: 'http://device/app/chat/', acpSend: () => ({}) });
    try {
      const click = async (text: string) => {
        const button = desktopButton(page.doc as never, text);
        if (!button) throw new Error(`Missing button ${text}`);
        await page.act(() => button.click());
      };
      await click('Terminal');
      await click('Split right');
      const area = page.doc.querySelector<HTMLElement>('[data-cells]');
      if (!area) throw new Error('Missing terminal area');
      Object.defineProperty(area, 'clientWidth', { configurable: true, value: 300 });
      Object.defineProperty(area, 'clientHeight', { configurable: true, value: 200 });
      await page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
      const before = area.querySelectorAll('[data-cell-kind="terminal"]').length;
      await click('Split right');
      const after = area.querySelectorAll('[data-cell-kind="terminal"]').length;
      const notice = page.doc.querySelector('[role="status"]')?.textContent ?? '';
      if (before !== 1 || after !== 1 || !notice.includes('There is not enough room for another pane')) {
        return { ok: false, reason: `narrow split: before=${before}, after=${after}, notice=${notice}`, diff: 'narrow split refusal' };
      }
      ctx.recorder.event('desktop.terminals-split-simply.narrow', { before, after, notice });
    } finally {
      await page.close();
    }
    return { ok: true };
  },
}];
