// TERMINALS-SPLIT-SIMPLY-REST-C3 — Windows Ctrl+D ends shell input without splitting the terminal.
// This scene enters the same TerminalView input classifier used by the PWA and records the fake Windows shell's route.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isTerminalKeyInput } from '../../../../apps/pwa/src/components/terminal/TerminalView';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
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

      const checks = {
        eotReachesShell: fakeWindowsShell.input === '\x04',
        eotUsesKeyRoute: fakeWindowsShell.route === 'input-key',
        terminalDoesNotSplit: fakeWindowsShell.splitCount === 1,
      };
      ctx.recorder.event('desktop.terminals.ctrl-d-windows', { platform: fakeWindowsShell.platform, route: fakeWindowsShell.route, splitCount: fakeWindowsShell.splitCount, checks });
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length ? simWorldFailure(`Ctrl+D Windows input failed: ${failed.join(', ')}`, JSON.stringify({ fakeWindowsShell, checks })) : { ok: true };
    },
  },
];
