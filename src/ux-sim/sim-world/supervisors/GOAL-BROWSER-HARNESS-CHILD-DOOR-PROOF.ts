import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { browserNames, desktopBrowserNames } from '../../../mcp/browser-group.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { getToolRuntime, registerToolRuntime, unregisterToolRuntime } from '../../../tool-runtime/registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-HARNESS-CHILD-DOOR-PROOF',
  title: 'Harness child receives desktop browser results through MCP without legacy calls',
  async run({ universeRoot, recorder }) {
    const home = mkdtempSync(join(universeRoot, 'browser-child-'));
    const { pane, views } = rig({ home });
    const page = new URL('https://' + crypto.randomUUID() + '.invalid/child');
    const actions: string[] = [], receipts: string[] = [], legacyCalls: string[] = [];
    await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const legacy = [...browserNames].filter(name => !desktopBrowserNames.has(name))
      .map(name => getToolRuntime(name)).filter(rt => rt !== undefined);
    for (const rt of legacy) {
      unregisterToolRuntime(rt.id);
      registerToolRuntime({ ...rt, run: async () => {
        legacyCalls.push(rt.id);
        throw new Error('Legacy browser path called');
      } });
    }
    setDesktopBrowserDeps({ home: () => home, fetchImpl: (url, init) => {
      actions.push(new URL(url).pathname.split('/').at(-1)!);
      return fetch(url, init);
    } });
    FakeWc.hook = method => method === 'Accessibility.getFullAXTree'
      ? { nodes: [{ nodeId: crypto.randomUUID(), role: { value: 'heading' }, name: { value: 'Child destination' } }] } : undefined;
    try {
      await pane.startBridge();
      const sessionId = crypto.randomUUID();
      const child = buildCliAgentTools(undefined, { sessionId, emitFeedback() {} }, home);
      const userText = 'Open ' + page.href + ' and read the page.';
      const result = await runCoreTurn({
        sessionId, userText, messages: [{ role: 'user', content: userText }],
        signal: new AbortController().signal, callbacks: {}, tools: child.specs,
        dispatchTool: (name, args) => child.dispatch(name, args),
      }, {
        stream: async (_messages, handlers, opts) => {
          const browser = opts?.tools?.find(tool => tool.name === 'browser');
          assert.ok(browser);
          assert.match(browser.description, /desktop_browser_/);
          const catalog = await child.dispatch('browser', {}) as { tools: { name: string }[] };
          assert.ok(catalog.tools.length > 0);
          assert.ok(catalog.tools.every(tool => tool.name.startsWith('desktop_browser_')));
          // Synthetic model events enter the same turn dispatcher used by the child.
          for (const [tool, args] of [
            ['desktop_browser_open', { url: page.href }], ['desktop_browser_snapshot', {}],
          ] as const) {
            assert.ok(catalog.tools.some(member => member.name === tool));
            const reply = await handlers.dispatchTool('browser', { tool, args }, { callId: crypto.randomUUID() });
            assert.equal((reply as { ok: boolean }).ok, true, JSON.stringify(reply));
            if (tool === 'desktop_browser_snapshot') assert.match(JSON.stringify(reply), /Child destination/);
            receipts.push(tool);
            recorder.event('harness.child.browser.receipt', { sessionId, tool, ok: true });
          }
          return 'Read the child destination.';
        },
      });
      assert.equal(result.stopReason, 'end_turn', result.errorMessage);
      assert.deepEqual(receipts, ['desktop_browser_open', 'desktop_browser_snapshot']);
      assert.ok(views.some(view => view.loads.includes(page.href)));
      assert.ok(pane.isAgentDriving());
      assert.deepEqual(actions, ['open', 'snapshot']);
      // Stale child calls cannot re-enter a legacy group member or direct MCP alias.
      for (const rt of legacy) {
        assert.equal((await child.dispatch('browser', { tool: rt.id, args: {} }) as { ok: boolean }).ok, false);
        const denied = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: rt.id, arguments: {} } }, { browserMode: 'desktop' });
        assert.equal(denied.error?.code, -32601);
      }
      assert.deepEqual(legacyCalls, []);
      pane.stopBridge();
      const unavailable = await child.dispatch('browser', { tool: 'desktop_browser_snapshot' }) as { ok: boolean };
      assert.equal(unavailable.ok, false);
      assert.deepEqual(legacyCalls, []);
      recorder.event('harness.child.browser.complete', { receipts, legacyCalls });
      return { ok: true };
    } finally {
      pane.stopBridge();
      FakeWc.hook = null;
      setDesktopBrowserDeps(null);
      for (const rt of legacy) { unregisterToolRuntime(rt.id); registerToolRuntime(rt); }
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
