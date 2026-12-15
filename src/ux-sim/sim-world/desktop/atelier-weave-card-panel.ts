import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32 } from 'node:zlib';
import { parseHTML } from 'linkedom';
import { parse } from 'yaml';
import { fixtureGlb } from './atelier-engine-runpod.js';
import { boothStudioPolicy, initialStudioState, studioReducer, type BoothExportView, type StudioState } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { handlePropEvent, initialPropState, type PropBounds } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import type { Gen3dBridge } from '../../../../apps/desktop/src/booth-studio/gen3d-preload.js';
import { registerStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { createStudioWindowHandler, runStudioAppCommand } from '../../../../apps/desktop/src/atelier-app/studio-commands.js';
import { canvasPanelKinds, layout } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { canvasWindow } from '../../../../apps/desktop/src/atelier-canvas/canvas-window.js';
import { mountCanvas, type Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { videoJob, videoSpec } from '../../../kit/compute-grant/client.js';
import { studioContractId } from '../../../kit/studio-mcp/weave-contract.js';
import canvasPolicy from '../../../../graphs/policies/atelier-canvas.yaml';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import type { SimWorldScenario } from '../types.js';

const imagePngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const panelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const renderPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const mp4Bytes = Buffer.from('000000146674797069736f6d0000000069736f6d', 'hex');

function pngTextChunk(keyword: string, value: string): Buffer {
  const type = Buffer.from('tEXt', 'ascii');
  const data = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(value, 'utf8')]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0, 0);
  return Buffer.concat([length, type, data, crc]);
}

function renderBoothPng(state: StudioState, assets: ReadonlyMap<string, Buffer>): Buffer {
  const attached = Object.entries(state.panels)
    .filter(([, slot]) => Boolean(slot.assetId))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([panelId, slot]) => {
      const png = assets.get(slot.assetId!) ?? Buffer.alloc(0);
      const digest = createHash('sha256').update(png).digest('hex');
      return `${panelId}:${slot.assetId}:${digest}`;
    })
    .join(';');
  const iendOffset = renderPng.length - 12;
  return Buffer.concat([
    renderPng.subarray(0, iendOffset),
    pngTextChunk('booth-panels', attached || 'none'),
    renderPng.subarray(iendOffset),
  ]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-WEAVE-CARD-PANEL',
  title: 'Canvas runs seven cards including brand panel before render, saves/lowers/plays weave, reopens identically in a new canvas, and refuses empty panel headline',
  async run(ctx) {
    const dir = await mkdtemp(join(tmpdir(), 'canvas-card-panel-'));
    const saveDir = join(dir, 'studio-out');
    const weavePath = join(dir, 'booth-panel.yaml');
    const seats = join(dir, 'seats.json');
    const glb = fixtureGlb('nurion');
    const prompt = `nurion-panel-${ctx.seed}`;
    const headline = `누리온 브랜드 패널 ${ctx.seed}`;
    const defaultPanelKind = canvasPanelKinds[0]!;
    let imageCalls = 0;
    let gen3dCalls = 0;
    let videoCalls = 0;
    let renderWithoutPanel: Buffer | undefined;
    let lastRenderedPng: Buffer | undefined;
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
            assert.ok(lastRenderedPng, 'render must produce PNG before video');
            assert.ok(renderWithoutPanel, 'baseline render without panel must be recorded');
            assert.equal(body.input.image_b64, lastRenderedPng.toString('base64'));
            assert.notEqual(body.input.image_b64, renderWithoutPanel.toString('base64'));
            assert.equal(body.input.prompt, prompt);
            assert.ok(typeof body.input.seconds === 'number' && videoSpec.durations.includes(body.input.seconds));
            return Response.json({ output: { videoUrl: new URL('/result.mp4', url).href }, left: '$0.40' });
          }
          return Response.error();
        }
        if (url.pathname === '/result.glb') return new Response(new Uint8Array(glb));
        if (url.pathname === '/result.mp4') return new Response(new Uint8Array(mp4Bytes));
        return Response.error();
      },
    });
    const studioEvents: string[] = [];
    const paintedText: string[] = [];
    let panelAssignedBeforeRender = false;
    try {
      await writeFile(seats, JSON.stringify({
        seats: [{ relay: relay.url.origin, token: 'fixture', llm: true, jobs: [studio.seat_jobs[0].id, videoJob] }],
      }));

      const studioIpc = new EventEmitter();
      const studioContents = { send: (channel: string, ...args: unknown[]) => { studioIpc.emit(channel, ...args); } };
      const bridge: Pick<Gen3dBridge, 'onStudioCommand' | 'replyStudioCommand'> & Pick<Gen3dBridge, 'onStudioCommandCancel'> = {
        onStudioCommand: callback => { studioIpc.on('elanous:studio-command:run', callback); },
        onStudioCommandCancel: callback => { studioIpc.on('elanous:studio-command:cancel', callback); },
        replyStudioCommand: (id, result) => { studioIpc.emit('elanous:studio-command:reply', { sender: studioContents }, id, result); },
      };
      const policy = boothStudioPolicy();
      let studioState = initialStudioState(policy);
      let props = initialPropState();
      let pictureSeq = 0;
      const panelAssetBytes = new Map<string, Buffer>();
      renderWithoutPanel = renderBoothPng(studioState, panelAssetBytes);
      const paintContext = {
        font: '',
        fillStyle: '',
        globalAlpha: 1,
        textAlign: 'center',
        textBaseline: 'middle',
        scale() {},
        translate() {},
        fillRect() {},
        strokeRect() {},
        setLineDash() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        fillText(text: string) { paintedText.push(text); },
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
        attachProp() { studioEvents.push('place'); },
        disposeProp() {},
        addPictures: async files => {
          studioEvents.push('panel');
          const id = `panel-asset-${++pictureSeq}`;
          const bytes = files[0] ? Buffer.from(await files[0].arrayBuffer()) : Buffer.alloc(0);
          panelAssetBytes.set(id, bytes);
          studioState = studioReducer(
            studioState,
            { type: 'add-asset', asset: { id, name: files[0]?.name ?? 'panel.png', widthPx: 1, heightPx: 1 } },
            policy,
          );
          return [id];
        },
        brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => false, supportsHangul: () => false } }),
        measure: (text, font) => Array.from(text).length * Number(font.match(/(\d+)px/u)?.[1] ?? 16),
        canvas: () => ({ width: 0, height: 0, getContext: () => paintContext }) as unknown as HTMLCanvasElement,
        canvasBlob: async () => new Blob([panelPng], { type: 'image/png' }),
        renderPng: async (_view?: BoothExportView) => {
          studioEvents.push('render');
          panelAssignedBeforeRender = Boolean(studioState.panels[defaultPanelKind]?.assetId);
          const rendered = renderBoothPng(studioState, panelAssetBytes);
          lastRenderedPng = rendered;
          return new Blob([new Uint8Array(rendered)], { type: 'image/png' });
        },
        say() {},
      });

      const windowHandler = createStudioWindowHandler({
        ipc: studioIpc,
        contents: async () => studioContents,
        saveDir,
      });
      const appCommand = (request: { id: string; args: Record<string, unknown> }, locale: 'en' | 'ko', signal?: AbortSignal) =>
        runStudioAppCommand(windowHandler, request, locale, undefined, signal);

      function openCanvasHost() {
        const { document, Event } = parseHTML('<html><body><div></div></body></html>');
        const root = document.querySelector('div')!;
        const ipcMain = new EventEmitter();
        const mainFrame = { url: '' };
        let state!: Snapshot;
        let pending: Promise<void> = Promise.resolve();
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
          dialog: {
            showSaveDialog: async () => ({ canceled: false, filePath: weavePath }),
            showOpenDialog: async () => ({ canceled: false, filePaths: [weavePath] }),
          },
          locale: () => 'ko', session: () => ({ seatsPath: seats, badges: async () => [] }),
          thumbnail: () => 'data:image/png;base64,' + panelPng.toString('base64'),
          appCommand,
        } as unknown as Parameters<typeof canvasWindow>[0])();
        const send = async (...args: unknown[]) =>
          ipcMain.listeners('canvas:action')[0]({ sender: webContents, senderFrame: mainFrame }, ...args);
        const click = async (key: string) => {
          const button = Array.from(root.querySelectorAll('button')).find(b => b.textContent === t('ko', 'canvas.' + key));
          assert.ok(button && !button.disabled, key);
          button.click();
          await pending;
        };
        return { root, Event, send, click, flush: () => pending, state: () => state };
      }

      const first = openCanvasHost();
      await first.send('init');
      assert.equal(first.state().model.cards.length, 7);
      assert.equal(first.state().model.edges.length, 6);
      assert.equal(first.root.querySelectorAll('article').length, 7);
      assert.equal(first.root.querySelectorAll('.wire').length, 6);
      assert.equal(first.root.querySelectorAll('article.pending').length, 0);

      // Browser-style overlong paste & input: no HTML maxlength attribute; clips to policy length and shows textLong warning.
      await first.send('input', prompt);
      const maxPanelLength = studio.app_bridge.max_text_length;
      const overlong = 'a'.repeat(maxPanelLength + 1);
      const clipped = overlong.slice(0, maxPanelLength);
      const panelInputEl = first.root.querySelector<HTMLInputElement>('article[data-id="panel"] input');
      assert.ok(panelInputEl, 'panel card must have a headline input');
      assert.equal(panelInputEl.getAttribute('maxlength'), null, 'panel input must not set HTML maxlength');
      assert.ok(panelInputEl.maxLength === undefined || panelInputEl.maxLength === -1, 'panel input must not set maxLength property that swallows overflow before JS warns');
      const pasteEvent = new first.Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(pasteEvent, 'clipboardData', {
        value: { getData: (type: string) => (type === 'text/plain' || type === 'text' ? overlong : '') },
      });
      panelInputEl.dispatchEvent(pasteEvent);
      await first.flush();
      assert.equal(pasteEvent.defaultPrevented, true, 'paste event must be handled');
      assert.equal(panelInputEl.value, clipped, 'overlong paste must be clipped to policy max_text_length');
      assert.equal(
        first.root.querySelector('article[data-id="panel"] .panel-error')?.textContent,
        t('ko', 'canvas.panel.textLong', { max: maxPanelLength }),
        'overlong paste must show canvas.panel.textLong warning',
      );
      panelInputEl.value = clipped + 'z';
      panelInputEl.dispatchEvent(new first.Event('input', { bubbles: true }));
      await first.flush();
      assert.equal(panelInputEl.value, clipped, 'overlong input must stay clipped to policy max_text_length');
      assert.equal(
        first.root.querySelector('article[data-id="panel"] .panel-error')?.textContent,
        t('ko', 'canvas.panel.textLong', { max: maxPanelLength }),
        'overlong input must keep showing canvas.panel.textLong warning',
      );

      // Enter valid headline -> warning clears, then run all 7 cards.
      panelInputEl.value = headline;
      panelInputEl.dispatchEvent(new first.Event('input', { bubbles: true }));
      await first.flush();
      assert.equal(first.root.querySelector('article[data-id="panel"] .panel-error'), null, 'valid headline must clear textLong warning');
      await first.click('all');

      assert.deepEqual(
        first.state().model.cards.map(c => c.state),
        ['done', 'done', 'done', 'done', 'done', 'done', 'done'],
      );
      assert.deepEqual(studioEvents, ['place', 'panel', 'render']);
      assert.equal(panelAssignedBeforeRender, true, 'panel must be generated and assigned before render');
      assert.ok(paintedText.includes(headline), 'booth studio must paint the panel headline');

      const panelCard = first.state().model.cards[4]!;
      assert.equal(panelCard.id, 'panel');
      assert.ok(panelCard.output?.path && panelCard.output.path.endsWith('.png'), 'panel card must produce a PNG filename');
      assert.deepEqual(await readFile(join(saveDir, panelCard.output.path)), panelPng);
      assert.ok(first.root.querySelector('article[data-id="panel"].done img'), 'panel card must show PNG preview');

      const renderCard = first.state().model.cards[5]!;
      assert.ok(renderCard.output?.path && renderCard.output.path.endsWith('.png'));
      const renderedWithPanel = await readFile(join(saveDir, renderCard.output.path));
      const expectedRenderWithPanel = renderBoothPng(studioState, panelAssetBytes);
      const expectedPanelDigest = createHash('sha256').update(panelPng).digest('hex');
      const assignedAssetId = studioState.panels[defaultPanelKind]?.assetId;
      assert.ok(assignedAssetId, 'panel asset must be attached to booth state');
      assert.deepEqual(renderedWithPanel, expectedRenderWithPanel);
      assert.notDeepEqual(renderedWithPanel, renderWithoutPanel, 'rendered booth with panel must differ from render without panel');
      assert.ok(
        renderedWithPanel.includes(Buffer.from(`${defaultPanelKind}:${assignedAssetId}:${expectedPanelDigest}`, 'utf8')),
        'rendered booth PNG must reflect attached panel id and panel PNG',
      );

      const videoCard = first.state().model.cards[6]!;
      assert.ok(videoCard.output?.path && videoCard.output.path.endsWith('.mp4'));
      assert.deepEqual(await readFile(join(dir, canvasPolicy.output_folder, videoCard.output.path)), mp4Bytes);

      // Move a card, save as Weave, verify lowering and playWeave through the panel node.
      await first.send('move', 'panel', 840, 460);
      const savedLayout = layout(first.state().model);
      await first.click('weaveSave');
      const yaml = await readFile(weavePath, 'utf8');
      assert.ok(!yaml.includes(headline), 'weave YAML must not contain literal panel headline');
      assert.ok(!yaml.includes(prompt), 'weave YAML must not contain literal prompt');
      const graph = parse(yaml);
      const panelNode = graph.nodes.find((n: { id: string }) => n.id === 'panel');
      assert.deepEqual(panelNode, {
        id: 'panel',
        type: canvasPolicy.weave.node_type,
        requires: studioContractId('panel.generate'),
        with: { text: '$input.panel_text', panel: '$input.panel_kind' },
      });
      assert.deepEqual(lowerGraphV2(yaml).errors, []);

      const playResult = await playWeave({
        yaml,
        root: dir,
        setOverride: {
          name: 'nurion-panel',
          trigger: { prompt, panel_text: headline, panel_kind: defaultPanelKind },
          stubs: {
            image: { result: { png_path: 'source.png' } },
            gen3d: { result: { glb_path: 'model.glb' } },
            placement: { result: {} },
            panel: { result: { panel_id: defaultPanelKind, png_path: 'panel.png', notes: ['gradient'] } },
            render: { result: { png_path: 'render.png' } },
            video: { result: { mp4_path: 'result.mp4' } },
          },
        },
      });
      if (!playResult.ok) throw new Error(playResult.error);
      const route = playResult.play.steps.filter(s => s.type === 'node-enter').map(s => (s as { node: string }).node);
      assert.deepEqual(route, ['image', 'gen3d', 'placement', 'panel', 'render', 'video', 'done']);
      assert.equal(playResult.play.status, 'done');
      assert.equal(playResult.play.costUsd, 0);

      // Open the saved weave in a fresh canvas window and verify identical 7 cards, 6 edges, and positions.
      const second = openCanvasHost();
      await second.send('init');
      await second.click('weaveOpen');
      assert.equal(second.state().model.cards.length, 7);
      assert.equal(second.state().model.edges.length, 6);
      assert.equal(layout(second.state().model), savedLayout);
      assert.equal(second.state().model.panelText, '');

      // Run again with empty panel headline -> panel fails with textEmpty, render waits (queued).
      await second.send('input', prompt);
      await second.click('all');
      assert.deepEqual(
        second.state().model.cards.map(c => c.state),
        ['done', 'done', 'done', 'done', 'failed', 'queued', 'queued'],
      );
      assert.equal(second.state().model.cards[4]!.reason, t('ko', 'canvas.panel.textEmpty'));
      assert.deepEqual(studioEvents, ['place', 'panel', 'render', 'place']);
      assert.equal(imageCalls, 2);
      assert.equal(gen3dCalls, 2);
      assert.equal(videoCalls, 1);

      ctx.recorder.event('desktop.check', {
        states: ['done', 'done', 'done', 'done', 'done', 'done', 'done'],
        studioEvents,
        panelAssignedBeforeRender,
        renderDiffersWithPanel: !renderedWithPanel.equals(renderWithoutPanel!),
        overlongClipped: true,
        route,
        emptyRefusal: second.state().model.cards[4]!.reason,
        renderStateOnEmpty: second.state().model.cards[5]!.state,
      });
      return { ok: true };
    } finally {
      await relay.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  },
}];
