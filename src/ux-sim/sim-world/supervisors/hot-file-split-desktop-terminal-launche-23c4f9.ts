import { readFileSync, writeFileSync } from 'node:fs';
import { deepStrictEqual, equal } from 'node:assert/strict';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { terminalLaunchers } from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';
import {
  DESKTOP_TERMINAL_LAUNCHERS_POLICY,
  DESKTOP_TERMINAL_LAUNCHERS_PATH,
  handleDesktopTerminalLaunchers,
  loadDesktopTerminalLaunchers,
} from '../../../nexus/api/desktop-terminal-launchers-route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-DESKTOP-TERMINAL-LAUNCHE-23C4F9',
  title: 'Terminal launcher catalog composes independent pane and sign-in policies',
  async run(ctx) {
    try {
      const catalog = parse(readFileSync(DESKTOP_TERMINAL_LAUNCHERS_POLICY, 'utf8'));
      equal(typeof catalog.panes, 'string', 'pane settings must live in a separate policy');
      equal(typeof catalog.sign_in, 'string', 'sign-in settings must live in a separate policy');
      const shipped = loadDesktopTerminalLaunchers();
      deepStrictEqual(shipped, terminalLaunchers());

      // Exercise the existing inline-policy input through the real loader and route.
      const [shell] = catalog.launchers.filter((entry: { command?: string }) => entry.command === '');
      const inlinePath = join(ctx.universeRoot, 'inline-terminal-policy.yaml');
      const minPanePx = 240 + ctx.seed;
      writeFileSync(inlinePath, stringify({
        ...catalog,
        launchers: [shell],
        panes: {
          min_pane_px: minPanePx,
          divider_px: 8,
          max_panes: 2,
          storage_key: 'desktop.inlinePanes',
          running_seconds: 15,
        },
        sign_in: { cache_seconds: 30 },
      }));
      const inline = loadDesktopTerminalLaunchers(inlinePath);
      deepStrictEqual(inline.panes, { minPanePx, dividerPx: 8, maxPanes: 2, storageKey: 'desktop.inlinePanes', runningMs: 15_000 });
      deepStrictEqual(inline.signIn, { cacheMs: 30_000 });
      const response = await handleDesktopTerminalLaunchers(new Request(new URL(DESKTOP_TERMINAL_LAUNCHERS_PATH, 'http://localhost')), {
        authorize: () => true,
        policy: () => loadDesktopTerminalLaunchers(inlinePath),
        which: () => null,
      });
      equal(response.status, 200);
      deepStrictEqual(await response.json(), {
        launchers: [{ id: 'shell', label: 'Shell', command: '', key: '5', install: '', icon: 'terminal', installed: true, signedIn: null }],
      });
      ctx.recorder.event('desktop.terminal-launcher-policy', { seed: ctx.seed, minPanePx, launchers: shipped.launchers.length });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'terminal-launcher-policy', diff: String(error) };
    }
  },
}];
