// Real desktop controls, terminal views, ACP client and shells; display and daemon transport are simulated.
import { desktopButton } from './overview-render.js';
import { readFileSync } from 'node:fs';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY-REST-C1',
  title: 'Directional split creates independent working terminals',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://device/app/chat/', pretendToBeVisual: true });
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const install = (key: string, value: unknown) => { saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); };
    const inputs: Array<{ id: string; data: string }> = [];
    const spawned: string[] = [];
    const processes = new Map<string, ChildProcessWithoutNullStreams>();
    const processErrors: string[] = [];
    class FakeSocket extends dom.window.EventTarget {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      readyState = 0; binaryType = '';
      constructor(_url: string) { super(); queueMicrotask(() => { if (this.readyState === 0) { this.readyState = 1; this.dispatchEvent(new dom.window.Event('open')); } }); }
      send(raw: string) {
        const frame = JSON.parse(raw) as { id: number; method: string; params?: { terminalId?: string; data?: string } };
        const id = frame.params?.terminalId ?? '';
        if (frame.method === 'terminal/spawn') {
          spawned.push(id);
          if (!processes.has(id)) {
            const shell = spawn('/bin/sh', [], { cwd: ctx.universeRoot, stdio: ['pipe', 'pipe', 'pipe'] });
            processes.set(id, shell);
            shell.on('error', (error) => processErrors.push(`${id}: ${error.message}`));
            shell.stderr.on('data', (data) => processErrors.push(`${id}: ${String(data)}`));
            shell.stdout.on('data', (data) => {
              const text = `[elanous/term/terminalOutput] ${id}\n${JSON.stringify({ terminalId: id, data: String(data) })}\n<<elanous-term-end ${id}>>`;
              const params = { sessionId: 'session', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } } };
              if (this.readyState === 1) this.dispatchEvent(new dom.window.MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params }) }));
            });
          }
        }
        if (frame.method === 'terminal/input') {
          const data = frame.params?.data ?? '';
          inputs.push({ id, data });
          const shell = processes.get(id);
          if (!shell || shell.exitCode !== null || shell.stdin.destroyed) processErrors.push(`${id}: shell unavailable`);
          else shell.stdin.write(data);
        }
        const result = frame.method === 'initialize' ? {} : frame.method === 'session/new' ? { sessionId: 'session' }
          : frame.method === 'terminal/spawn' ? { status: 'attached', snapshot: '', shell: 'shell', at: 0 }
          : frame.method === 'terminal/list' ? { terminals: [] } : { delivered: true };
        queueMicrotask(() => { if (this.readyState === 1) this.dispatchEvent(new dom.window.MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }) })); });
      }
      close() { if (this.readyState >= 2) return; this.readyState = 3; this.dispatchEvent(new dom.window.CloseEvent('close', { code: 1000 })); }
    }
    install('window', dom.window); install('document', dom.window.document); install('navigator', dom.window.navigator);
    install('WebSocket', FakeSocket); install('IS_REACT_ACT_ENVIRONMENT', true);
    const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));
    install('fetch', async () => new Response(wasm, { status: 200 }));
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null });
    Object.defineProperty(dom.window, 'matchMedia', { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1201 });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 801 });
    Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 });
    try {
      const React = requirePwa('react') as { createElement: (...args: any[]) => any; act: (fn: () => Promise<void> | void) => Promise<void> };
      const { createRoot } = requirePwa('react-dom/client') as { createRoot: (el: Element) => { render(node: unknown): void; unmount(): void } };
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { DaemonClient } = await import('../../../../apps/pwa/src/lib/daemon-client.js');
      const { CellShell } = await import('../../../../apps/pwa/src/components/cells/CellShell.js');
      const { XtermView } = await import('../../../../apps/pwa/src/components/terminal/TerminalView.js');
      const { sendToTerminal } = await import('../../../../apps/pwa/src/components/terminal/terminal-input-registry.js');
      const client = new DaemonClient({ baseUrl: 'http://device', token: '', provider: 'anthropic' });
      const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
      client.fetchJson = async () => ({ launchers: [shell] }) as never;
      const root = createRoot(dom.window.document.getElementById('root')!);
      const tick = async (ms = 120) => React.act(async () => { await new Promise((r) => setTimeout(r, ms)); });
      const click = async (text: string) => {
        const button = desktopButton(dom.window.document as never, text);
        if (!button) throw new Error(`Missing button ${text}`);
        await React.act(() => button.click());
      };
      // A split makes the place first and asks there what to open (#60586): the shell is chosen in the new place.
      const pickShell = async () => {
        const options = dom.window.document.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"] [data-terminal-launcher-option="shell"]');
        if (options.length !== 1) throw new Error(`One place asks what to open, saw ${options.length}`);
        await React.act(() => options[0]!.click());
      };
      try {
        for (const how of ['button', 'key'] as const) for (const direction of ['right', 'down'] as const) {
          dom.window.localStorage.clear(); inputs.length = 0; spawned.length = 0;
          await React.act(() => root.render(React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: 'http://device', token: '', provider: '' }, setConfig() {}, sessionId: 'session', setSessionId() {} } }, React.createElement(CellShell, { key: `${how}-${direction}`, desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions', Terminal: XtermView }))));
          await tick(); await click('Terminal'); await click('Split'); await tick(); await pickShell(); await tick();
          const original = dom.window.document.querySelector<HTMLElement>('[data-cell-kind="terminal"]')?.dataset.cellSession ?? '';
          const originalHost = dom.window.document.querySelector('[data-cell-kind="terminal"] [data-xterm-host]');
          await React.act(() => { dom.window.dispatchEvent(new dom.window.Event('resize')); });
          if (how === 'button') await click(direction === 'right' ? 'Split' : 'Split down');
          else {
            const mac = /Mac/i.test(dom.window.navigator.platform || dom.window.navigator.userAgent);
            const keys = mac ? { key: 'd', metaKey: true, shiftKey: direction === 'down' } : { key: direction === 'right' ? '=' : '-', altKey: true, shiftKey: true };
            await React.act(() => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { ...keys, bubbles: true })); });
          }
          await tick(); await pickShell(); await tick(250);
          const cells = [...dom.window.document.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
          const ids = cells.map((cell) => cell.dataset.cellSession ?? '');
          const rects = cells.map((node) => [node.style.left, node.style.top, node.style.width, node.style.height]);
          const expected = direction === 'right' ? [['0px','0px','601px','801px'],['601px','0px','600px','801px']] : [['0px','0px','1201px','401px'],['0px','401px','1201px','400px']];
          const readScreens = () => cells.map((cell) => {
            const host = cell.querySelector('[data-xterm-host]') as (HTMLDivElement & { __elanousTerm?: { buffer: { active: { length: number; getLine(y: number): { translateToString(trim: boolean): string } | undefined } } } }) | null;
            const term = host?.__elanousTerm;
            return term ? Array.from({ length: term.buffer.active.length }, (_, y) => term.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n') : '';
          });
          const commands = ["printf 'LEFT-%s\\n' $((21+21))\n", "printf 'RIGHT-%s\\n' $((7*9))\n"];
          const expectedOutput = ['LEFT-42', 'RIGHT-63'];
          const accepted = ids.map((id, i) => sendToTerminal(id, commands[i] ?? ''));
          let screens = readScreens();
          for (let attempt = 0; attempt < 20 && !expectedOutput.every((text, i) => screens[i]?.includes(text)); attempt++) {
            await tick(100); screens = readScreens();
          }
          const preserved = !!original && ids[0] === original && !!originalHost && cells[0]?.querySelector('[data-xterm-host]') === originalHost;
          const ok = preserved && ids.length === 2 && ids.every(Boolean) && new Set(ids).size === 2 && JSON.stringify(rects) === JSON.stringify(expected)
            && processErrors.length === 0 && ids.every((id, i) => accepted[i] && spawned.includes(id) && processes.get(id)?.exitCode === null
              && screens[i]?.includes(expectedOutput[i]!) && !screens[i]?.includes(expectedOutput[1 - i]!)
              && inputs.some((item) => item.id === id && item.data === commands[i]));
          ctx.recorder.event('desktop.split.real-terminal', { how, direction, ids, rects, screens, spawned, inputs, processErrors, ok });
          if (!ok) return simWorldFailure(`${how} ${direction}: ${JSON.stringify({ ids, rects, screens, spawned, inputs, processErrors })}`);
        }
        return { ok: true };
      } finally { await React.act(() => root.unmount()); }
    } finally {
      for (const shell of processes.values()) { shell.stdin.destroy(); shell.kill(); }
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as unknown as Record<string, unknown>)[key]; }
      dom.window.close();
    }
  },
}];
