import assert from 'node:assert/strict';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/desktop-browser-policy.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { Cdp } from '../../../browser-shared/browser-agent-actions.js';
import type { BridgeAction } from '../../../../apps/desktop/src/browser-bridge.js';
import { rig } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';
import fixture from './browser-accessibility.fixture.json';

// Real tool -> bridge transport seam -> BrowserPane -> guarded CDP. No browser/model/process is launched.
// The deterministic visual actor recognizes two pinned valid PNG frames, not arbitrary live images.
export const simWorldScenarios: readonly SimWorldScenario[] = ['gallery', 'empty-tree', 'empty-frame', 'handoff'].map(edge => ({
  id: edge === 'gallery' ? 'GOAL-BROWSER-ACCESSIBILITY-TREE-FALLBACK-PROOF' : `BROWSER-ACCESSIBILITY-TREE-FALLBACK-${edge}`,
  title: `Sparse accessibility visual assistance: ${edge}`,
  async run(ctx) {
    const { pane, views } = rig(join(ctx.universeRoot, 'browser'));
    const tool = async (action: string, args: Record<string, unknown> = {}) =>
      await DESKTOP_BROWSER_RUNTIMES.find(rt => rt.id === `desktop_browser_${action}`)!.run(args, { surface: 'mcp' }) as Record<string, unknown>;
    const frames: string[] = [];
    let index = 0, shots = 0, keys = 0, rich = false;
    const requested = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    setDesktopBrowserDeps({
      home: () => ctx.universeRoot, paneId: () => undefined,
      readDir: () => [policy.agent.bridge_file],
      readText: () => JSON.stringify({ port: 1, token: 'synthetic-bridge' }),
      fetchImpl: async (url, init) => {
        try {
          const result = await pane.agentAction(new URL(url).pathname.split('/').at(-1) as BridgeAction, JSON.parse(String(init.body)));
          return Response.json({ ok: true, ...result });
        } catch (error) {
          return Response.json({ ok: false, code: (error as { code?: string }).code, error: String(error) });
        }
      },
    });
    try {
      assert.equal((await tool('open', { url: fixture.url })).ok, true);
      const wc = views.find(view => view.webContents.url === fixture.url)!.webContents;
      const original = wc.debugger.sendCommand;
      // Seed varies ignored AX noise while preserving the page's visible state.
      const noise = Array.from({ length: Math.floor(ctx.random() * 4) }, (_, i) => ({ nodeId: `noise-${i}`, ignored: true }));
      const cdp: Cdp = async (method, params) => {
        if (method === 'Accessibility.getFullAXTree') return { nodes: edge === 'empty-tree' ? [] : [
          fixture.nodes[0],
          { ...fixture.nodes[1], role: { value: rich ? 'heading' : 'canvas' }, name: { value: rich ? 'Gallery instructions' : '' } }, ...noise,
        ] };
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
        if (method === 'DOM.querySelector') return { nodeId: 2 };
        if (method === 'DOM.describeNode') return { node: { backendNodeId: 2 } };
        if (method === 'Page.captureScreenshot') {
          shots++;
          if (edge === 'handoff') { requested.resolve(); await release.promise; }
          return { data: edge === 'empty-frame' ? '' : fixture.frames[index] };
        }
        if (method === 'Input.dispatchKeyEvent') {
          assert.equal(params?.key, 'ArrowRight');
          if (params?.type === 'keyUp') { keys++; index = 1; }
          return {};
        }
        return original(method, params);
      };
      Object.assign(wc.debugger, { sendCommand: cdp });
      if (edge === 'handoff') {
        const pending = tool('snapshot');
        await requested.promise;
        try { assert.equal((await tool('handoff')).ok, true); } finally { release.resolve(); }
        const result = await pending;
        assert.equal(result.ok, false);
        assert.equal(result.code, 'handed-off');
        assert.equal(result.dataB64, undefined);
      } else if (edge === 'empty-frame') {
        const result = await tool('snapshot');
        assert.equal(result.ok, false);
        assert.equal(result.code, 'eval-error');
        assert.equal(result.dataB64, undefined);
      } else {
        const read = async () => {
          const result = await tool('snapshot');
          assert.equal(result.ok, true);
          assert.equal(result.mediaType, 'image/png');
          assert.equal(result.trust, 'untrusted');
          assert.equal(JSON.parse(String(result.output)).data.visionFallback.reason, 'sparse-accessibility');
          assert.equal(result.namedContentNodes, 0);
          frames.push(String(result.dataB64));
          return result.dataB64;
        };
        // Task: advance the image-only gallery from the red frame to the green frame.
        assert.equal(await read(), fixture.frames[0]);
        assert.equal((await tool('press_key', { key: 'ArrowRight' })).ok, true);
        assert.equal(await read(), fixture.frames[1]);
        assert.equal(keys, 1);
        assert.equal(shots, 2);
        if (edge === 'gallery') {
          assert.equal((await tool('snapshot', { selector: 'canvas' })).dataB64, undefined);
          rich = true;
          const text = await tool('snapshot');
          assert.equal(text.dataB64, undefined);
          assert.match(String(text.snapshot), /Gallery instructions/);
          assert.equal(shots, 2);
        }
      }
      ctx.recorder.event('browser.accessibility.proof', { edge, shots, keys, frames: frames.length, status: 'verified' });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'accessibility-fallback-contract', diff: String(error) };
    } finally {
      release.resolve();
      pane['disposeTabs']();
      setDesktopBrowserDeps(null);
    }
  },
}));
