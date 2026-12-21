import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { fixtureGlb } from './atelier-engine-runpod.js';
import { atelierProduct } from '../../../../apps/desktop/src/booth-studio/atelier-product.js';
import { boothStudioPolicy, initialStudioState, studioReducer, type BoothExportView } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { handlePropEvent, initialPropState, type PropBounds } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import type { Gen3dBridge } from '../../../../apps/desktop/src/booth-studio/gen3d-preload.js';
import { registerStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { startAtelierApp } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import { mountCanvas, type Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { serveStudioStdio } from '../../../../apps/desktop/src/studio-mcp/entry.js';
import { deviceSeatsFile } from '../../../kit/compute-grant/client.js';
import { appPolicy, commandFlag, studioRequestDir, studioResultPath, type StudioResult } from '../../../kit/studio-mcp/app-bridge.js';
import productPolicy from '../../../../graphs/policies/atelier-product.yaml';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const imagePngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const renderPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-WEAVE-CARD-PLACE-RENDER',
  title: 'Canvas runs prompt through image, 3D, booth.place and booth.render via app-shell reopening a closed studio window; MCP calls the same booth.render; timeout fails placement',
  run: ctx => runPlacementScene(ctx, 'all'),
}];

export async function runPlacementScene(ctx: SimWorldScenarioContext, target: 'all' | 'render') {
    const dir = await mkdtemp(join(ctx.universeRoot, 'canvas-place-render-'));
    const home = join(dir, 'home');
    const userData = join(dir, 'userdata');
    const downloads = join(dir, 'downloads');
    const saveDir = join(downloads, atelierProduct.saveFolder('ko'));
    const seats = deviceSeatsFile(home);
    const executable = join(dir, 'launcher');
    const appPath = join(import.meta.dir, '../../../../apps/desktop');
    const canvasPage = join(appPath, 'src/atelier-canvas/canvas.html');
    const glb = fixtureGlb('nurion');
    const prompt = `nurion-${ctx.seed}`;
    const relay = Bun.serve({
      hostname: grant.relay.bind, port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/me')) return Response.json({ badge: { left: '$1' } });
        if (url.pathname.endsWith('/images')) {
          assert.equal((await request.json() as { prompt: string }).prompt, prompt);
          return Response.json({ data: [{ b64_json: imagePngB64 }] });
        }
        if (url.pathname.endsWith('/run')) {
          assert.equal((await request.json() as { input: { image_b64: string } }).input.image_b64, imagePngB64);
          return Response.json({ output: { modelUrl: new URL('/result', url).href } });
        }
        if (url.pathname === '/result') return new Response(new Uint8Array(glb));
        return Response.error();
      },
    });
    const openWindows: Array<{ close(): void }> = [];
    try {
      await mkdir(dirname(seats), { recursive: true });
      await mkdir(userData, { recursive: true });
      await mkdir(downloads, { recursive: true });
      await writeFile(executable, '', { mode: 0o700 });
      await writeFile(join(userData, productPolicy.code_entry.skip_marker), '');
      await writeFile(seats, JSON.stringify({
        seats: [{ grant: 'grant_0123456789ab', relay: relay.url.origin, token: 'fixture', llm: true, jobs: [studio.seat_jobs[0].id] }],
      }));

      const appEvents = new EventEmitter();
      const ipcEvents = new EventEmitter();
      const policy = boothStudioPolicy();
      let studioState = initialStudioState(policy);
      let props = initialPropState();
      const attached = new Set<string>();
      const renderedViews: Array<string | undefined> = [];
      let respond = true;

      const { document } = parseHTML('<html><body><div></div></body></html>');
      const root = document.querySelector('div')!;
      let state!: Snapshot;
      let pending: Promise<void>;
      const studioWindows: FakeWindow[] = [];
      let canvasWin: FakeWindow | undefined;
      let menuItems: Array<{ label?: string; submenu?: Array<{ label?: string; click?: () => void }> }> = [];

      const send = async (...args: unknown[]) =>
        ipcEvents.listeners('canvas:action')[0]({ sender: canvasWin!.webContents, senderFrame: canvasWin!.webContents.mainFrame }, ...args);
      const render = mountCanvas(root, (...args) => { pending = send(...args); });

      class FakeWindow extends EventEmitter {
        destroyed = false;
        minimized = false;
        loading = true;
        readonly webContents: EventEmitter & {
          readonly mainFrame: { url: string };
          readonly session: EventEmitter;
          setWindowOpenHandler: () => undefined;
          isLoadingMainFrame: () => boolean;
          send?: (channel: string, ...args: unknown[]) => void;
        };

        constructor() {
          super();
          this.webContents = Object.assign(new EventEmitter(), {
            mainFrame: { url: '' },
            session: new EventEmitter(),
            setWindowOpenHandler: () => undefined,
            isLoadingMainFrame: () => this.loading,
          });
          openWindows.push(this);
        }

        async loadFile(file: string) {
          readFileSync(file);
          this.loading = false;
          this.webContents.mainFrame.url = pathToFileURL(file).href;
          if (file === canvasPage) {
            canvasWin = this;
            this.webContents.send = (_channel: string, snapshot: unknown) => {
              state = structuredClone(snapshot as Snapshot);
              render(state);
            };
          } else {
            studioWindows.push(this);
            if (respond) {
              this.webContents.send = (channel: string, ...args: unknown[]) => {
                this.webContents.emit(channel, ...args);
              };
              const bridge: Pick<Gen3dBridge, 'onStudioCommand' | 'replyStudioCommand'> & Partial<Pick<Gen3dBridge, 'onStudioCommandCancel'>> = {
                onStudioCommand: callback => { this.webContents.on('elanous:studio-command:run', callback); },
                onStudioCommandCancel: callback => { this.webContents.on('elanous:studio-command:cancel', callback); },
                replyStudioCommand: (id, result) => {
                  ipcEvents.emit('elanous:studio-command:reply', { sender: this.webContents }, id, result);
                },
              };
              registerStudioCommandApply(bridge, {
                policy,
                state: () => studioState,
                props: () => props,
                dispatch: action => { studioState = studioReducer(studioState, action, policy); },
                propAction: action => {
                  const result = handlePropEvent({ type: 'booth.prop.requested', action }, props, studioState.dims);
                  props = result.state;
                  return result;
                },
                parseProp: async (bytes): Promise<{ bounds: PropBounds; faces: number }> => {
                  assert.deepEqual(Buffer.from(bytes), glb);
                  return { bounds: { min: [0, -0.25, 0], max: [0.5, 0.25, 0.25] }, faces: 1 };
                },
                measureProp: model => model,
                attachProp: id => { attached.add(id); },
                disposeProp() {},
                // C3 runs panel.generate before booth.render; register generated panel asset in studio state.
                addPictures: async files => {
                  const id = `panel-asset-${files[0]?.name ?? 'panel.png'}`;
                  studioState = studioReducer(
                    studioState,
                    { type: 'add-asset', asset: { id, name: files[0]?.name ?? 'panel.png', widthPx: 1, heightPx: 1 } },
                    policy,
                  );
                  return [id];
                },
                brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => false, supportsHangul: () => false } }),
                measure: () => 0,
                canvas: () => ({
                  width: 0, height: 0,
                  getContext: () => ({
                    font: '', fillStyle: '', globalAlpha: 1, textAlign: 'center', textBaseline: 'middle',
                    scale() {}, translate() {}, fillRect() {}, strokeRect() {}, setLineDash() {},
                    createLinearGradient: () => ({ addColorStop() {} }), fillText() {},
                  }),
                }) as unknown as HTMLCanvasElement,
                canvasBlob: async () => new Blob([renderPng], { type: 'image/png' }),
                renderPng: async (view?: BoothExportView) => {
                  // Both Canvas and MCP must render with the placed GLB already attached.
                  assert.equal(props.props.length, 1);
                  assert.ok(attached.has(props.props[0]!.id), 'the placed prop must be attached before rendering');
                  renderedViews.push(view?.view);
                  return new Blob([renderPng], { type: 'image/png' });
                },
                say() {},
              });
            }
          }
          this.webContents.emit('did-finish-load');
        }

        isDestroyed() { return this.destroyed; }
        isMinimized() { return this.minimized; }
        restore() { this.minimized = false; }
        focus() {}
        close() {
          if (this.destroyed) return;
          this.emit('close');
          this.destroyed = true;
          this.emit('closed');
        }
      }

      const app = Object.assign(appEvents, {
        requestSingleInstanceLock: () => true,
        whenReady: async () => undefined,
        setName: () => undefined,
        setAboutPanelOptions: () => undefined,
        quit: () => undefined,
        getAppPath: () => appPath,
        getLocale: () => 'ko',
        getPath: (name: string) => name === 'userData' ? userData : downloads,
        isPackaged: false,
        getVersion: () => '0.0.0',
      });
      const ipcMain = Object.assign(ipcEvents, {
        handle: () => undefined,
      });

      await startAtelierApp({
        app,
        BrowserWindow: FakeWindow,
        dialog: {
          showMessageBox: async () => undefined,
          showSaveDialog: async () => ({ canceled: true }),
          showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        },
        ipcMain,
        Menu: {
          buildFromTemplate: (items: typeof menuItems) => items,
          setApplicationMenu: (items: typeof menuItems) => { menuItems = items; },
        },
      } as unknown as Parameters<typeof startAtelierApp>[0], {
        platform: 'win32',
        args: [],
        isolatedUserData: home,
        studioHome: home,
        canvasThumbnail: () => 'data:image/png;base64,' + imagePngB64,
      });

      // Studio opens on startup; open Canvas via app menu, then close Studio so Canvas Run-All must reopen it through app-shell.
      assert.equal(studioWindows.length, 1);
      const canvasMenuItem = menuItems.flatMap(m => m.submenu ?? []).find(entry => entry.label === productPolicy.canvas.name.ko);
      assert.ok(canvasMenuItem?.click, 'canvas menu item must be wired');
      canvasMenuItem.click();
      assert.ok(canvasWin, 'canvas window must open');
      studioWindows[0].close();
      assert.equal(studioWindows[0].isDestroyed(), true);

      const click = async (key: string) => {
        const button = Array.from(root.querySelectorAll('button')).find(b => b.textContent === t('ko', 'canvas.' + key));
        assert.ok(button && !button.disabled, key);
        button.click();
        await pending;
      };

      await send('init');
      await send('input', prompt);
      // C3 requires panel headline so the brand panel card passes before render.
      await send('panel-text', prompt);
      // Video is runnable now. Select render to stop before submitting a video job.
      if (target === 'render') await send('select', 'render');
      await click(target === 'render' ? 'selected' : 'all');

      // C3 inserts panel at index 4 (render=5, video=6).
      assert.deepEqual(state.model.cards.slice(0, 6).map(c => c.state), ['done', 'done', 'done', 'done', 'done', 'done']);
      assert.deepEqual(state.model.cards.map(c => c.kind), ['prompt', 'image', 'gen3d', 'placement', 'panel', 'render', 'video']);
      if (target === 'render') {
        assert.equal(state.model.cards[6].state, 'empty');
      } else {
        assert.equal(state.model.cards[6].state, 'failed');
        assert.equal(state.model.cards[6].reason, studio.video.refusals['no-credit'].ko);
      }
      assert.equal(studioWindows.length, 2, 'app-shell must reopen the closed studio window once for place+panel+render');
      assert.equal(studioWindows[1].isDestroyed(), false);
      assert.equal(props.props.length, 1);
      assert.equal(attached.size, 1);
      const firstRun = state.model.cards;
      const firstPlacementNote = state.model.cards[3].output?.left;
      assert.ok(firstPlacementNote?.includes('center'), 'placement wall note must be visible in snapshot');
      assert.ok(firstPlacementNote?.includes('m'), 'placement size note must be visible in snapshot');
      const renderFile = state.model.cards[5].output?.path;
      assert.ok(renderFile, 'render card must produce a PNG filename');
      assert.match(renderFile, /\.png$/);
      const savedCanvasPng = await readFile(join(saveDir, renderFile));
      assert.deepEqual(savedCanvasPng, renderPng);
      assert.deepEqual(Array.from(root.querySelectorAll('article.pending span'), n => n.textContent), []);

      // Call the same booth.render through Codex MCP stdio bridge -> second-instance -> app-shell studioCommand.
      const chunks: string[] = [];
      const mcpRequest = {
        jsonrpc: '2.0', id: ctx.seed, method: 'tools/call',
        params: { name: 'booth.render', arguments: { view: 'front' } },
      };
      await serveStudioStdio(Readable.from([JSON.stringify(mcpRequest) + '\n']), new Writable({
        write(chunk, _encoding, done) { chunks.push(chunk.toString()); done(); },
      }), {
        cwd: dir, locale: 'ko',
        runner: { run: async () => { throw new Error('Unexpected 3D generation'); } },
        appBridge: {
          home, platform: 'linux', ownerExecutable: executable,
          launch: async (_exe, argv) => {
            appEvents.emit('second-instance', {}, ['atelier', commandFlag, argv[1]]);
            const deadline = performance.now() + productPolicy.code_entry.result_ms;
            while (!existsSync(studioResultPath(argv[1])) && performance.now() < deadline) await delay(appPolicy.poll_ms);
            assert.ok((await readFile(studioResultPath(argv[1]))).length);
          },
        },
      });
      const mcpResult = JSON.parse(chunks.join('')).result.structuredContent as StudioResult;
      assert.equal(typeof mcpResult.png_path, 'string');
      assert.deepEqual(await readFile(mcpResult.png_path as string), renderPng);
      assert.deepEqual(await readdir(studioRequestDir(home)), []);
      assert.deepEqual(renderedViews, ['corner', 'front']);
      assert.notEqual(mcpResult.png_path, join(saveDir, renderFile));
      if (target === 'render') {
        ctx.recorder.event('desktop.check', {
          remaining: firstRun.filter(card => card.state !== 'done').map(card => card.kind),
          props: props.props.length, renderedViews, pngBytes: savedCanvasPng.length,
        });
        return { ok: true } as const;
      }

      // Unresponsive studio window -> placement fails with app-timeout text, render waits (queued).
      respond = false;
      studioWindows[1].close();
      await send('input', prompt);
      await click('all');
      assert.equal(state.model.cards[1].state, 'done');
      assert.equal(state.model.cards[2].state, 'done');
      assert.equal(state.model.cards[3].state, 'failed');
      assert.equal(state.model.cards[3].reason, appPolicy.refusals['app-timeout'].ko);
      assert.equal(state.model.cards[4].state, 'queued');
      assert.equal(state.model.cards[5].state, 'queued');
      assert.equal(state.model.cards[6].state, 'queued');

      const check = {
        states: firstRun.map(card => card.state),
        studioReopenedFromClosed: studioWindows.length >= 2,
        placementNote: firstPlacementNote,
        props: props.props.length,
        renderedViews,
        mcpRenderMatches: true,
        timeoutRefusal: appPolicy.refusals['app-timeout'].ko,
      };
      ctx.recorder.event('desktop.check', check);
      assert.equal(check.placementNote, firstRun.find(card => card.kind === 'placement')?.output?.left);
      return { ok: true } as const;
    } finally {
      for (const win of openWindows) win.close();
      await relay.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
}
