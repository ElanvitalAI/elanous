// Exercise the real sheet renderer and its daemon-list input, not a reconstructed busy predicate.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { TerminalTabs } from '../../../../apps/pwa/src/components/terminal/TerminalTabs';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import type { SimWorldScenario } from '../types.js';

const require = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const React = require('react') as { createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown };
type Row = { props: Record<string, unknown> };
type Tree = { root: { findAllByType(type: string): Row[] }; unmount(): void };
const renderer = require('react-test-renderer') as { act(callback: () => void | Promise<void>): Promise<void>; create(element: unknown): Tree };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-UPDATE-BUSY-SIGNAL-SHEET-FU',
  title: 'Sheet busy signal covers active owner and recent terminal output',
  async run(ctx) {
    const originalWindow = globalThis.window;
    let tree: Tree | undefined;
    try {
      // There is no daemon log endpoint in this simulated window; disable its retrying forwarder.
      const storage = new Map([
        ['elanous.webterm.tabs', '["owner","output","idle","dead"]'],
        ['elanous.pwa.debug.forward', 'off'],
      ]);
      (globalThis as { window: unknown }).window = {
        localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
      };
      const rows = [
        { terminalId: 'owner', isAlive: true, ownerRunUsage: 'running' },
        { terminalId: 'output', isAlive: true, lastOutputAt: Date.now() - 1000 },
        { terminalId: 'idle', isAlive: true, lastOutputAt: Date.now() - 60000 },
        { terminalId: 'dead', isAlive: false, ownerRunUsage: 'running' },
      ];
      const acp = { state: 'OPEN', close() {}, onState: () => () => {}, send: async () => ({ terminals: rows }) };
      const value = { client: { connectAcp: () => acp }, sessionId: 'sim-session', config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, setSessionId() {} };
      await renderer.act(async () => {
        tree = renderer.create(React.createElement(DaemonContext.Provider, { value: value as never },
          React.createElement(TerminalTabs, { activeId: 'owner', onActiveChange() {}, variant: 'sheet',
            renderSheet: (model: { actions: unknown }) => React.createElement('div', null, model.actions) })));
      });
      assert.deepEqual(tree!.root.findAllByType('div').map(row => row.props['data-elanous-terminal-running']).filter(v => v !== undefined), ['true', 'true', 'false', 'false']);
      assert.equal(tree!.root.findAllByType('span').find(row => row.props.hidden === true)?.props['data-elanous-terminal-running'], 'true');
      ctx.recorder.event('sheet.busy', { owner: true, recentOutput: true, idle: false, dead: false, universe: join(ctx.universeRoot, 'state') });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      if (tree) await renderer.act(async () => { tree!.unmount(); });
      if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else globalThis.window = originalWindow;
    }
  },
}];
