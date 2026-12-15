import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { parse, stringify } from 'yaml';
import { canvasWindow } from '../../../../apps/desktop/src/atelier-canvas/canvas-window.js';
import { mountCanvas, type Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { layout } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { parseGraphLayoutYaml } from '../../../graph-v2/layout-file.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import type { SimWorldScenario } from '../types.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const glb = Buffer.from('glTF\u0002\0\0\0\x30\0\0\0\u001c\0\0\0JSON{"asset":{"version":"2.0"}} ');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-WEAVE-CANVAS-SAVE',
  title: 'Save, play and reopen a weave, then run its cards with a local relay',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'canvas-'));
    const path = join(dir, 'demo.yaml');
    const seats = join(dir, 'seats.json');
    const calls: string[] = [];
    const relay = Bun.serve({
      hostname: grant.relay.bind, port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/me')) return Response.json({ badge: { left: '$1' } });
        if (url.pathname.endsWith('/images')) {
          calls.push('image');
          return Response.json({ data: [{ b64_json: png }] });
        }
        if (url.pathname.endsWith('/run')) {
          assert.equal((await request.json() as { input: { image_b64: string } }).input.image_b64, png);
          calls.push('gen3d');
          return Response.json({ output: { modelUrl: new URL('/result', url).href } });
        }
        if (url.pathname === '/result') return new Response(glb);
        return Response.error();
      },
    });
    try {
      const { document } = parseHTML('<html><body><div></div></body></html>');
      const root = document.querySelector('div')!;
      const ipcMain = new EventEmitter();
      const mainFrame = { url: '' };
      let state!: Snapshot;
      let pending: Promise<void>;
      const render = mountCanvas(root, (...args) => { pending = send(...args); });
      const webContents = Object.assign(new EventEmitter(), {
        mainFrame, setWindowOpenHandler() {},
        send(_: string, snapshot: Snapshot) { state = structuredClone(snapshot); render(state); },
      });
      class Window extends EventEmitter {
        webContents = webContents;
        isDestroyed() { return false; }
        async loadFile(file: string) { mainFrame.url = pathToFileURL(file).href; }
      }
      canvasWindow({
        BrowserWindow: Window, ipcMain, app: { getAppPath: () => dir, getPath: () => dir },
        dialog: { showSaveDialog: async () => ({ filePath: path }), showOpenDialog: async () => ({ filePaths: [path] }) },
        locale: () => 'ko', session: () => ({ seatsPath: seats, badges: async () => [] }),
        thumbnail: () => 'data:image/png;base64,' + png,
      } as unknown as Parameters<typeof canvasWindow>[0])();
      const send = async (...args: unknown[]) => ipcMain.listeners('canvas:action')[0]({ sender: webContents, senderFrame: mainFrame }, ...args);
      const word = (key: string) => t('ko', 'canvas.' + key);
      async function click(key: string) {
        const button = Array.from(root.querySelectorAll('button')).find(b => b.textContent === word(key));
        assert.ok(button && !button.disabled, key);
        button.click();
        await pending;
      }
      await send('init');
      await send('move', 'image', -ctx.seed, 42);
      const original = layout(state.model);
      await click('weaveSave');
      assert.deepEqual(readdirSync(dir).sort(), ['demo.layout.yaml', 'demo.yaml']);
      const yaml = readFileSync(path, 'utf8');
      assert.equal(parseGraphLayoutYaml(readFileSync(join(dir, 'demo.layout.yaml'), 'utf8')).nodes.image.y, 42);
      assert.deepEqual(lowerGraphV2(yaml).errors, []);
      const result = await playWeave({ yaml, root: dir, setOverride: {
        name: 'nurion', trigger: { prompt: 'nurion', panel_text: '누리온', panel_kind: studio.app_bridge.panels[0] },
        stubs: {
          image: { result: { png_path: 'source.png' } }, gen3d: { result: { glb_path: 'model.glb' } },
          placement: { result: {} }, panel: { result: { panel_id: studio.app_bridge.panels[0], png_path: 'panel.png' } },
          render: { result: { png_path: 'render.png' } },
          video: { result: { mp4_path: 'result.mp4' } },
        },
      } });
      if (!result.ok) throw Error(result.error);
      const route = result.play.steps.filter(s => s.type === 'node-enter').map(s => (s as { node: string }).node);
      // C3 inserts the panel node between placement and render (6 weave nodes).
      assert.deepEqual(route, ['image', 'gen3d', 'placement', 'panel', 'render', 'video', 'done'], route.join(' → '));
      assert.equal(result.play.status, 'done');
      assert.equal(result.play.costUsd, 0);
      await send('undo');
      assert.notEqual(layout(state.model), original);
      await click('template');
      assert.equal(layout(state.model), original);
      assert.equal(state.model.history.length, 0);
      writeFileSync(seats, JSON.stringify({ seats: [{ relay: relay.url.origin, token: 'fixture', llm: true, jobs: [studio.seat_jobs[0].id] }] }));
      await send('input', 'nurion');
      await click('all');
      assert.deepEqual(calls, ['image', 'gen3d']);
      assert.deepEqual(state.model.cards.slice(1, 3).map(c => c.state), ['done', 'done']);
      await send('disconnect', 'image', 'gen3d');
      await click('weaveSave');
      assert.equal(root.querySelector('section p')?.textContent, word('weaveCut'));
      assert.equal(readFileSync(path, 'utf8'), yaml);
      writeFileSync(path, yaml.replace('id: video', 'id: unknown'));
      await click('weaveOpen');
      assert.equal(root.querySelector('section p')?.textContent, word('weaveBad'));
      const doc = parse(yaml);
      doc.edges.at(-1).map.ok = 'review';
      doc.nodes.push({ id: 'review', type: 'extract', requires: 'outside.review@1' });
      doc.edges.push({ from: 'review', on: 'outcome', map: { ok: 'done', fail: 'failed' } });
      writeFileSync(path, stringify(doc));
      await click('weaveOpen');
      assert.equal(root.querySelector('[data-id="review"].pending span')?.textContent, word('weaveExternal'));
      await send('input', 'nurion');
      await click('all');
      assert.deepEqual(calls, ['image', 'gen3d', 'image', 'gen3d']);
      assert.equal(state.model.cards.at(-1)?.state, 'pending');
      ctx.recorder.event('desktop.weave-canvas-save', { route, calls, cost: result.play.costUsd, external: 'pending' });
      return { ok: true };
    } finally {
      await relay.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
