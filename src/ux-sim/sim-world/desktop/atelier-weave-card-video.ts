import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { fixtureGlb } from './atelier-engine-runpod.js';
import { boothStudioPolicy, initialStudioState, studioReducer, type BoothExportView } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { handlePropEvent, initialPropState, type PropBounds } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import type { Gen3dBridge } from '../../../../apps/desktop/src/booth-studio/gen3d-preload.js';
import { registerStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { createStudioWindowHandler, runStudioAppCommand } from '../../../../apps/desktop/src/atelier-app/studio-commands.js';
import { canvasWindow } from '../../../../apps/desktop/src/atelier-canvas/canvas-window.js';
import { mountCanvas, type Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { videoJob, videoSpec } from '../../../kit/compute-grant/client.js';
import { REFUSAL_TEXT } from '../../../kit/compute-grant/relay.js';
import canvasPolicy from '../../../../graphs/policies/atelier-canvas.yaml';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import type { SimWorldScenario } from '../types.js';

const imagePngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const renderPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const mp4Bytes = Buffer.from('000000146674797069736f6d0000000069736f6d', 'hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-WEAVE-CARD-VIDEO',
  title: 'Canvas runs all seven cards from prompt to video MP4, then run-selected on video hits seat-cap-reached without regenerating earlier cards',
  async run(ctx) {
    const dir = await mkdtemp(join(tmpdir(), 'canvas-card-video-'));
    const saveDir = join(dir, 'renders');
    const seats = join(dir, 'seats.json');
    const glb = fixtureGlb('nurion');
    const prompt = `nurion-video-${ctx.seed}`;
    let imageCalls = 0;
    let gen3dCalls = 0;
    let videoCalls = 0;
    const videoDurations: number[] = [];
    const relay = Bun.serve({
      hostname: grant.relay.bind, port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/me')) return Response.json({ badge: { left: '$1' } });
        if (url.pathname.endsWith('/images')) {
          imageCalls++;
          assert.equal((await request.json() as { prompt: string }).prompt, prompt);
          return Response.json({ data: [{ b64_json: imagePngB64 }] });
        }
        if (url.pathname.endsWith('/run')) {
          const body = await request.json() as { job: string; input: Record<string, unknown> };
          if (body.job === studio.seat_jobs[0].id) {
            gen3dCalls++;
            assert.equal(body.input.image_b64, imagePngB64);
            return Response.json({ output: { modelUrl: new URL('/result.glb', url).href }, left: '$0.80' });
          }
          if (body.job === videoJob) {
            videoCalls++;
            assert.equal(body.input.image_b64, renderPng.toString('base64'));
            assert.equal(body.input.prompt, prompt);
            assert.ok(typeof body.input.seconds === 'number' && videoSpec.durations.includes(body.input.seconds));
            videoDurations.push(body.input.seconds);
            if (videoCalls === 1) {
              return Response.json({ output: { videoUrl: new URL('/result.mp4', url).href }, left: '$0.40' });
            }
            return Response.json(
              { error: { code: 'seat-cap-reached', message: REFUSAL_TEXT['seat-cap-reached'] } },
              { status: 402 },
            );
          }
          return Response.error();
        }
        if (url.pathname === '/result.glb') return new Response(new Uint8Array(glb));
        if (url.pathname === '/result.mp4') return new Response(new Uint8Array(mp4Bytes));
        return Response.error();
      },
    });
    try {
      await writeFile(seats, JSON.stringify({
        seats: [{ relay: relay.url.origin, token: 'fixture', llm: true, jobs: [studio.seat_jobs[0].id, videoJob] }],
      }));

      const studioIpc = new EventEmitter();
      const studioContents = { send: (channel: string, ...args: unknown[]) => { studioIpc.emit(channel, ...args); } };
      const bridge: Pick<Gen3dBridge, 'onStudioCommand' | 'replyStudioCommand'> = {
        onStudioCommand: callback => { studioIpc.on('elanous:studio-command:run', callback); },
        replyStudioCommand: (id, result) => { studioIpc.emit('elanous:studio-command:reply', { sender: studioContents }, id, result); },
      };
      const policy = boothStudioPolicy();
      let studioState = initialStudioState(policy);
      let props = initialPropState();
      let placeCalls = 0;
      let panelCalls = 0;
      let renderCalls = 0;
      let pictureSeq = 0;
      const paintContext = {
        font: '', fillStyle: '', globalAlpha: 1, textAlign: 'center', textBaseline: 'middle',
        scale() {}, translate() {}, fillRect() {}, strokeRect() {}, setLineDash() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        fillText() {},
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
        attachProp() { placeCalls++; },
        disposeProp() {},
        // C3 runs panel.generate before booth.render; record panel asset in studio state.
        addPictures: async files => {
          panelCalls++;
          const id = `panel-asset-${++pictureSeq}`;
          studioState = studioReducer(
            studioState,
            { type: 'add-asset', asset: { id, name: files[0]?.name ?? 'panel.png', widthPx: 1, heightPx: 1 } },
            policy,
          );
          return [id];
        },
        brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => false, supportsHangul: () => false } }),
        measure: () => 0,
        canvas: () => ({ width: 0, height: 0, getContext: () => paintContext }) as unknown as HTMLCanvasElement,
        canvasBlob: async () => new Blob([renderPng], { type: 'image/png' }),
        renderPng: async (_view?: BoothExportView) => {
          renderCalls++;
          return new Blob([renderPng], { type: 'image/png' });
        },
        say() {},
      });

      const windowHandler = createStudioWindowHandler({
        ipc: studioIpc,
        contents: async () => studioContents,
        saveDir,
      });
      const appCommand = (request: { id: string; args: Record<string, unknown> }, locale: 'en' | 'ko') =>
        runStudioAppCommand(windowHandler, request, locale);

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
        dialog: { showSaveDialog: async () => ({ canceled: true }), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
        locale: () => 'ko', session: () => ({ seatsPath: seats, badges: async () => [] }),
        thumbnail: () => 'data:image/png;base64,' + renderPng.toString('base64'),
        appCommand,
      } as unknown as Parameters<typeof canvasWindow>[0])();
      const send = async (...args: unknown[]) => ipcMain.listeners('canvas:action')[0]({ sender: webContents, senderFrame: mainFrame }, ...args);
      const click = async (key: string) => {
        const button = Array.from(root.querySelectorAll('button')).find(b => b.textContent === t('ko', 'canvas.' + key));
        assert.ok(button && !button.disabled, key);
        button.click();
        await pending;
      };

      await send('init');
      assert.equal(root.querySelectorAll('article.pending').length, 0);
      await send('input', prompt);
      // C3 requires panel headline so the brand panel card passes before render and video.
      await send('panel-text', prompt);
      await click('all');

      // C3 adds the brand panel card (7 cards total; render=5, video=6).
      assert.deepEqual(state.model.cards.map(c => c.state), ['done', 'done', 'done', 'done', 'done', 'done', 'done']);
      assert.equal(root.querySelectorAll('article.pending').length, 0);
      assert.equal(imageCalls, 1);
      assert.equal(gen3dCalls, 1);
      assert.equal(placeCalls, 1);
      assert.equal(panelCalls, 1);
      assert.equal(renderCalls, 1);
      assert.equal(videoCalls, 1);
      assert.deepEqual(videoDurations, [Math.max(...videoSpec.durations)]);
      const videoFile = state.model.cards[6].output?.path;
      assert.ok(videoFile && videoFile.endsWith('.mp4'), 'video card must produce an MP4 filename');
      const savedMp4 = await readFile(join(dir, canvasPolicy.output_folder, videoFile));
      assert.deepEqual(savedMp4, mp4Bytes);
      assert.equal(state.model.cards[6].output?.preview, state.model.cards[5].output?.preview);

      // Select video card and run-selected: only video is requested again, fails with seat-cap-reached, earlier cards untouched.
      await send('select', 'video');
      await click('selected');
      assert.equal(videoCalls, 2);
      assert.equal(imageCalls, 1);
      assert.equal(gen3dCalls, 1);
      assert.equal(placeCalls, 1);
      assert.equal(panelCalls, 1);
      assert.equal(renderCalls, 1);
      assert.deepEqual(state.model.cards.slice(0, 6).map(c => c.state), ['done', 'done', 'done', 'done', 'done', 'done']);
      assert.equal(state.model.cards[6].state, 'failed');
      assert.equal(state.model.cards[6].reason, studio.video.refusals['seat-cap-reached'].ko);

      ctx.recorder.event('desktop.check', {
        states: ['done', 'done', 'done', 'done', 'done', 'done', 'done'],
        pendingBadges: 0,
        videoDurations,
        secondRunRefusal: state.model.cards[6].reason,
        counts: { imageCalls, gen3dCalls, placeCalls, panelCalls, renderCalls, videoCalls },
      });
      return { ok: true };
    } finally {
      await relay.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  },
}];
