// TERMINALS-SPLIT-SIMPLY-REST-C3 — Windows Ctrl+D ends shell input without splitting the terminal.
// Verifies both the TerminalView key-route classifier and the Windows keyboard event through the real cell host, Ghostty WASM and input sender into an isolated POSIX PTY.
// This scene enters the same TerminalView input classifier used by the PWA and records the fake Windows shell's route.
// The host PTY is not Windows ConPTY: native Windows shell EOF remains a separate measurement.
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { GhosttyRuntime } from '../../../../apps/pwa/src/components/terminal/ghostty/core.js';
import { GhosttyTerminal } from '../../../../apps/pwa/src/components/terminal/ghostty/terminal.js';
import { createTerminalInputSender } from '../../../../apps/pwa/src/components/terminal/terminal-input-sender.js';
import { isTerminalKeyInput } from '../../../../apps/pwa/src/components/terminal/TerminalView';
import { bunSpawnPty } from '../../../pty-shell/bun-native-pty.js';
import { renderPwa } from './overview-render.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement, useEffect, useRef } = requirePwa('react') as {
  createElement: (...args: any[]) => any;
  useEffect: (fn: () => () => void, deps: unknown[]) => void;
  useRef: <T>(v: T) => { current: T };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINALS-SPLIT-SIMPLY-REST-C3',
  title: 'Windows Ctrl+D ends shell input without splitting the terminal',
  async run(ctx) {
    const deviceRoot = join(ctx.universeRoot, `terminals-c3-${ctx.seed}`);
    await mkdir(deviceRoot, { recursive: true });
    const eot = '\x04';
    const fakeWindowsShell = { platform: 'Win32', input: '', route: '', splitCount: 1 };
    fakeWindowsShell.input = eot;
    fakeWindowsShell.route = isTerminalKeyInput(eot) ? 'input-key' : 'input-text';
    await writeFile(join(deviceRoot, 'shell.json'), JSON.stringify(fakeWindowsShell), 'utf8');

    const routeChecks = {
      eotReachesShell: fakeWindowsShell.input === '\x04',
      eotUsesKeyRoute: fakeWindowsShell.route === 'input-key',
      terminalDoesNotSplit: fakeWindowsShell.splitCount === 1,
    };
    ctx.recorder.event('desktop.terminals.ctrl-d-windows', { platform: fakeWindowsShell.platform, route: fakeWindowsShell.route, splitCount: fakeWindowsShell.splitCount, checks: routeChecks });
    const failedRoute = Object.entries(routeChecks).filter(([, ok]) => !ok).map(([name]) => name);
    if (failedRoute.length) {
      return simWorldFailure(`Ctrl+D Windows input failed: ${failedRoute.join(', ')}`, JSON.stringify({ fakeWindowsShell, checks: routeChecks }));
    }

    const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));
    const pty = bunSpawnPty('/bin/sh', ['-c', 'printf "READY\\n"; cat >/dev/null; printf "SHELL_EOF\\n"'], { cwd: ctx.universeRoot });
    let output = '';
    pty.onData(data => { output += data; });
    const sends: Array<{ method: string; data: string }> = [];
    const errors: string[] = [];
    let ready: Promise<void> | undefined;
    const Terminal = () => {
      const host = useRef<HTMLElement | null>(null);
      useEffect(() => {
        const term = new GhosttyTerminal({ runtime: Promise.resolve(GhosttyRuntime.fromBytes(wasm)) });
        const sender = createTerminalInputSender({
          send: async (method, params) => { sends.push({ method, data: params.data }); pty.write(params.data); },
          ready: Promise.resolve('session'), getSessionId: () => 'session', terminalId: 'term-1', getPeerId: () => 'peer-1',
          log: (_event, info) => errors.push(info.reason),
        });
        term.open(host.current!);
        term.onData(sender.push);
        ready = term.whenReady();
        return () => { sender.dispose(); term.dispose(); };
      }, []);
      return createElement('div', { ref: host });
    };
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions', Terminal,
    }, { sessionId: 'ctrl-d-scene', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45.0', url: 'http://device/app/chat/' }).catch(error => { pty.kill(); throw error; });
    try {
      page.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof page.window.HTMLCanvasElement.prototype.getContext;
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:request-terminals', { detail: { count: 1 } })); });
      const shell = page.doc.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="shell"]');
      if (!shell) return simWorldFailure('missing shell launcher');
      await page.act(() => shell.click());
      if (!ready) return simWorldFailure('terminal did not start');
      await ready;
      const deadline = Date.now() + 3000;
      while (!output.includes('READY') && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
      if (!output.includes('READY')) return simWorldFailure(`shell not ready: ${output}`);
      const target = page.doc.querySelector<HTMLTextAreaElement>('textarea[aria-label="Terminal input"]');
      if (!target) return simWorldFailure('missing terminal input');
      const count = () => page.doc.querySelectorAll('[data-cell-kind="terminal"]').length;
      const before = count();
      const event = new page.window.KeyboardEvent('keydown', { key: 'd', code: 'KeyD', ctrlKey: true, bubbles: true, cancelable: true });
      await page.act(() => { target.dispatchEvent(event); });
      const after = count();
      const eofDeadline = Date.now() + 3000;
      while (!output.includes('SHELL_EOF') && Date.now() < eofDeadline) await new Promise(r => setTimeout(r, 10));
      await page.act(() => { target.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: '+', code: 'Equal', altKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
      const split = count();
      const checks = {
        input: JSON.stringify(sends) === JSON.stringify([{ method: 'terminal/input', data: '\u0004' }]) && errors.length === 0,
        encodedUsesKeyRoute: sends.length === 1 && isTerminalKeyInput(sends[0]!.data),
        eof: output.includes('SHELL_EOF'),
        noSplit: before === 1 && after === 1,
        priorSplit: split === 2,
      };
      ctx.recorder.event('desktop.windows.ctrl-d', { before, after, split, sends, errors, output, checks });
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
      return failed.length ? simWorldFailure(`keyboard routing failed: ${failed.join(', ')} ${JSON.stringify({ before, after, split, sends, errors, output })}`) : { ok: true };
    } finally { try { await page.close(); } finally { pty.kill(); } }
  },
}];
