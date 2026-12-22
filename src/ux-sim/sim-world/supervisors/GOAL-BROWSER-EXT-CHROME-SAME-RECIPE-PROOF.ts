import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import facts from '../../worlds/browser-extension-recipe-facts.yaml';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { callCompanion, setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { WorldBridge } from '../../../browser-world/bridge.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger, type StepReceipt } from '../../../browser-world/receipts.js';
import type { SimWorldScenario } from '../types.js';

export function extensionRecipeScenario(browserName = facts.browser, browserVersion = ''): SimWorldScenario { return {
  id: 'GOAL-BROWSER-EXT-CHROME-SAME-RECIPE-PROOF',
  title: 'The same recorded recipe repeats through the Chrome extension with shared receipts',
  async run(ctx) {
    const home = ctx.universeRoot;
    const configDir = join(home, '.elanous');
    const policy = parseWorldPolicy();
    const unused = async (): Promise<never> => { throw new Error('Unexpected external effect'); };
    const ports = { callTool: unused, listTools: unused, runCli: unused, runLocal: unused };
    const desktop = new WorldBridge({ home, configDir, policy, ports, surface: 'desktop', log: () => {} });
    const world = new WorldBridge({ home, configDir, policy, ports, surface: 'companion', log: () => {} });
    const hub = new CompanionHub({ home, port: 0, world, log: () => {} });
    const { port, code } = hub.start();
    const tab = { id: 7, url: facts.site, title: 'Recipe', groupId: -1, windowId: 1, active: true };
    const f = fakeChrome([tab]);
    const ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName, browserVersion });
    const selector = `[data-el="${facts.target}"]`;
    const bridgeDir = join(configDir, 'desktop');
    mkdirSync(bridgeDir, { recursive: true });
    writeFileSync(join(bridgeDir, 'browser-bridge.json'), JSON.stringify({ port, token: 'scene', pid: process.pid }));
    const desktopClicks: string[] = [];
    setDesktopBrowserDeps({ home: () => home, paneId: () => undefined, fetchImpl: async (url, init) => {
      const action = url.split('/').pop();
      const args = JSON.parse(String(init.body));
      if (action === 'click') {
        desktopClicks.push(args.selector);
        desktop.recordAction({ action, url: facts.site, title: tab.title, input: args.selector, ok: true, result: 'done', ms: 0 });
      }
      return Response.json({ ok: true, url: facts.site, webDemoSupported: true,
        recording: true, ...(action === 'state' ? { handoff: { mode: 'returned' } } : {}), clicked: args.selector,
        observed: [{ verb: 'click', target: facts.target }] });
    } });
    setCompanionToolDeps({ home: () => home });
    const invoke = async (action: string, ...options: string[]) => {
      const output: string[] = [];
      const exits: number[] = [];
      const program = new Command();
      registerDesktopVerbs(program.command('browser'), line => output.push(line), code => exits.push(code), {
        demo: { root: configDir, signingKey: 'scene-key-for-functional-recipe-storage' },
      });
      await program.parseAsync(['node', 'eln', 'browser', 'demo', action, 'scene-e', ...options]);
      return { output: output.at(-1)!, exits };
    };
    try {
      assert.deepEqual((await invoke('record')).exits, []);
      const recipePath = join(configDir, 'recipes/web/scene-e.json');
      const recorded = readFileSync(recipePath, 'utf8');
      assert.deepEqual(JSON.parse((await invoke('repeat')).output), { revision: 1, completed: 1 });
      assert.deepEqual(desktopClicks, [selector]);
      await ext.connect(code);
      await waitFor(() => ext.status().paired);
      assert.deepEqual(await ext.share(tab.id), { ok: true });
      const result = await invoke('repeat', '--companion-tab', String(tab.id));
      assert.deepEqual(result.exits, []);
      assert.deepEqual(JSON.parse(result.output), { revision: 1, completed: 1 });
      assert.equal(desktopClicks.length, 1); // No fallback to the desktop.
      assert.ok(f.cdpSent.includes(`${tab.id} Input.dispatchMouseEvent`));
      assert.deepEqual(f.attachedLog, [tab.id]);
      assert.equal(readFileSync(recipePath, 'utf8'), recorded);
      const receipts = new StepLedger(configDir, policy).list().filter(r => r.action === 'click');
      const common = (r: StepReceipt) => ({ kind: r.kind, action: r.action, url: r.url, input: r.input, status: r.status, result: r.result });
      assert.equal(receipts.length, 2);
      assert.deepEqual(common(receipts.find(r => r.surface === 'companion')!), common(receipts.find(r => r.surface === 'desktop')!));
      for (const r of receipts) {
        assert.ok(r.id && r.run && r.at);
        assert.equal(typeof r.ms, 'number');
      }
      ctx.recorder.event('recipe.extension.success', { completed: 1, sameReceipt: true });
      const before = f.cdpSent.length;
      tab.url = facts.otherSite;
      const refused = await callCompanion('companion_browser_click', { tabId: tab.id, selector, recipeOrigin: new URL(facts.site).origin });
      assert.equal(refused.code, 'refused');
      assert.equal(f.cdpSent.length, before);
      assert.deepEqual((await invoke('repeat', '--companion-tab', String(tab.id))).exits, [1]);
      tab.url = facts.site;
      await ext.stop();
      assert.deepEqual((await invoke('repeat', '--companion-tab', String(tab.id))).exits, [1]);
      assert.deepEqual((await invoke('record', '--companion-tab', String(tab.id))).exits, [1]);
      ctx.recorder.event('recipe.extension.refused', { wrongOrigin: true, stopped: true });
      // No child processes: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
      return { ok: true };
    } finally {
      await ext.stop();
      hub.stop();
      setCompanionToolDeps(null);
      setDesktopBrowserDeps(null);
    }
  },
}; }

export const simWorldScenarios: readonly SimWorldScenario[] = [extensionRecipeScenario()];
