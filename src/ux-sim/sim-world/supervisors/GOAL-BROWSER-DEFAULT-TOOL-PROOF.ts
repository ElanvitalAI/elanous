import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { browserWindowRig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { estimateTokens } from '../../../tokens.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { dispatchToolByName, listToolRuntimes } from '../../../tool-runtime/registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-DEFAULT-TOOL-PROOF',
  title: 'Chat opens a visible page and an MCP child navigates through the default browser group',
  async run({ universeRoot }) {
    const home = mkdtempSync(join(universeRoot, 'browser-'));
    const { win, electron, views } = browserWindowRig({ home });
    const pane = new BrowserPane(win, electron, () => {}, home);
    const page = new URL('https://' + crypto.randomUUID() + '.invalid/');
    const rpc = (method: string, params = {}, restricted = false) =>
      handleMcpRequest({ jsonrpc: '2.0', id: 1, method, params }, restricted ? { tokenScope: 'mcp-public' } : {});
    const call = (args = {}, restricted = false) => rpc('tools/call', { name: 'browser', arguments: args }, restricted);
    setDesktopBrowserDeps({ home: () => home });
    try {
      await pane.startBridge();
      const list = (await rpc('tools/list')).result as { tools: { name: string }[] };
      const initial = list.tools.filter(t => /^(?:(?:desktop|companion)_)?browser(?:_|$)/.test(t.name));
      assert.deepEqual(initial.map(t => t.name), ['browser']);
      const expansion = (await call()).result as { structuredContent: { tools: { name: string }[] } };
      const members = expansion.structuredContent.tools;
      assert.ok(members.some(t => t.name === 'desktop_browser_snapshot'));
      assert.ok(members.some(t => t.name === 'browser_act'));
      assert.ok(estimateTokens(JSON.stringify(initial)) < estimateTokens(JSON.stringify(members)));
      assert.equal((await call({ tool: 'agent' })).error?.code, -32602);
      assert.equal((await call({}, true)).error?.code, -32601);
      assert.equal((await call({ tool: 'desktop_browser_open', args: { url: page.href } }, true)).error?.code, -32601);
      assert.equal(views.some(v => v.loads.includes(page.href)), false);

      const userText = 'Browse to ' + page.href;
      const status: string[] = [];
      const result = await runCoreTurn({
        sessionId: crypto.randomUUID(), userText, messages: [{ role: 'user', content: userText }],
        signal: new AbortController().signal, callbacks: { onStatus: line => status.push(line) },
        tools: listToolRuntimes('tui').filter(rt => rt.id === 'desktop_browser_open' || rt.id === 'web_search').map(rt => rt.spec),
        dispatchTool: (name, args) => dispatchToolByName(name, args, { surface: 'tui' }),
      }, {
        stream: async (_messages, handlers, opts) => {
          const open = opts?.tools?.find(tool => tool.name === 'desktop_browser_open');
          assert.ok(open);
          await handlers.dispatchTool(open.name, { url: page.href }, { callId: crypto.randomUUID() });
          return 'Page opened';
        },
      });
      assert.equal(result.stopReason, 'end_turn', result.errorMessage);
      assert.ok(views.some(v => v.loads.includes(page.href)));
      assert.ok(pane.isOpen());
      assert.ok(status.includes('Using browser · Opening page'));

      const harness = buildCliAgentTools(undefined, { sessionId: crypto.randomUUID(), emitFeedback() {} }, home);
      const browser = harness.specs.find(spec => spec.name === 'browser');
      assert.ok(browser);
      const catalog = await harness.dispatch(browser.name, {}) as { tools: { name: string }[] };
      const act = catalog.tools.find(tool => tool.name === 'browser_act');
      assert.ok(act);
      page.pathname = '/child';
      const child = await harness.dispatch(browser.name, { tool: act.name, args: { action: 'open', body: 'desktop', url: page.href } });
      assert.equal((child as { ok: boolean }).ok, true, JSON.stringify(child));
      assert.ok(views.some(v => v.loads.includes(page.href)));
      return { ok: true };
    } finally {
      pane.stopBridge();
      setDesktopBrowserDeps(null);
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
