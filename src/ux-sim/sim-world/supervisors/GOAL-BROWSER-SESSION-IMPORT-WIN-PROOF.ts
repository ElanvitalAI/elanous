import assert from 'node:assert/strict';
import { runAgentAction } from '../../../../apps/desktop/src/browser-pane-agent-drive.js';
import type { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import facts from '../../worlds/browser-extension-recipe-facts.yaml';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-BROWSER-SESSION-IMPORT-WIN-PROOF', 'Read the signed-in shared tab in place', 'shared'],
  ['BROWSER-SESSION-IMPORT-WIN-MOVED', 'A shared tab navigated away before import', 'not-shared'],
  ['BROWSER-SESSION-IMPORT-WIN-MULTIPLE', 'Two shares match the requested origin', 'ambiguous-share'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title, expected]): SimWorldScenario => ({
  id, title,
  async run(ctx) {
    const home = ctx.universeRoot;
    const hub = new CompanionHub({ home, port: 0, log: () => {} });
    const { port, code } = hub.start();
    const tab = { id: 7, url: facts.site, title: 'Private title', groupId: -1, windowId: 1, active: true };
    const second = { ...tab, id: 8, active: false };
    const f = fakeChrome([tab, second]);
    const ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: facts.browser });
    let guards = 0;
    const pane = {
      importDeps: { platform: 'win32' },
      tab: () => ({ view: { webContents: { getURL: () => facts.site } } }),
      spaces: { assertAgentMayAct: () => { guards++; } },
    } as unknown as BrowserPane;
    setDesktopBrowserDeps({
      home: () => home, paneId: () => undefined,
      readDir: () => ['browser-bridge.json'], readText: () => JSON.stringify({ port, token: 'scene' }),
      fetchImpl: async (url, init) => {
        assert.ok(url.endsWith('/v1/browser/import'));
        const result = await runAgentAction.call(pane, 'agent', 'import', JSON.parse(String(init.body)));
        return Response.json({ ok: true, ...result });
      },
    });
    setCompanionToolDeps({ home: () => home });
    try {
      await ext.connect(code);
      await waitFor(() => ext.status().paired);
      assert.deepEqual(await ext.share(tab.id), { ok: true });
      if (expected === 'not-shared') tab.url = facts.otherSite;
      if (expected === 'ambiguous-share') assert.deepEqual(await ext.share(second.id), { ok: true });
      const tool = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_import_session')!;
      const list = await tool.run({ list: true }, { surface: 'mcp' }) as Record<string, unknown>;
      assert.equal(list.sessionRoute, 'companion');
      assert.deepEqual(list.profiles, []);
      const result = await tool.run(expected === 'shared' ? {} : { site: facts.site }, { surface: 'mcp' }) as Record<string, unknown>;
      assert.equal(guards, 1);
      assert.ok(!JSON.stringify(result).includes(tab.title));
      if (expected === 'shared') {
        assert.equal(result.ok, true);
        assert.equal(result.via, 'companion');
        assert.equal(result.tabId, tab.id);
        assert.equal(result.imported, 0);
        assert.match(String(result.output), /companion_browser_snapshot/);
        assert.deepEqual(f.attachedLog, [tab.id]);
        assert.ok(f.cdpSent.includes(`${tab.id} Accessibility.getFullAXTree`));
      } else {
        assert.equal(result.ok, false);
        assert.equal(result.code, expected);
        assert.deepEqual(f.cdpSent, []);
      }
      ctx.recorder.event('session.windows', { outcome: result.code ?? result.via, attached: f.attachedLog.length });
      return { ok: true };
    } finally {
      await ext.stop();
      hub.stop();
      setCompanionToolDeps(null);
      setDesktopBrowserDeps(null);
    }
  },
}));
