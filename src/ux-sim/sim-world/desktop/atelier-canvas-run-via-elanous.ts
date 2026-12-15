import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { parse, stringify } from 'yaml';
import { fixtureGlb } from './atelier-engine-runpod.js';
import { boothStudioPolicy, initialStudioState, studioReducer, type BoothExportView } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { handlePropEvent, initialPropState, type PropBounds } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import type { Gen3dBridge } from '../../../../apps/desktop/src/booth-studio/gen3d-preload.js';
import { registerStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { createStudioWindowHandler, runStudioAppCommand } from '../../../../apps/desktop/src/atelier-app/studio-commands.js';
import { elanousPolicy } from '../../../../apps/desktop/src/atelier-canvas/canvas-elanous.js';
import { createCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { canvasToWeave } from '../../../../apps/desktop/src/atelier-canvas/canvas-weave.js';
import { canvasWindow } from '../../../../apps/desktop/src/atelier-canvas/canvas-window.js';
import { mountCanvas, type Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetUserConfig } from '../../../user-config.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { GRAPH_LAYOUT_API_VERSION, stringifyGraphLayoutYaml } from '../../../graph-v2/layout-file.js';
import { seatsFile } from '../../../kit/compute-grant/client.js';
import { readStudioJson, studioResultPath, writeStudioJson } from '../../../kit/studio-mcp/app-bridge.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { canvasAppBridge } from '../../../nexus/api/atelier-canvas-run-api.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { localNexusTokenPath } from '../../../nexus/local-endpoint.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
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
const externalContract = 'elanous.share@1';
const externalGen3dContract = 'elanous.gen3d@1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-CANVAS-RUN-VIA-ELANOUS',
  title: 'Saved seven-card canvas with one outside-namespace node runs via Elanous daemon, falls back to shell when absent, and continues without re-running done cards on mid-run drop',
  async run(ctx) {
    const previousDir = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const dir = await mkdtemp(join(tmpdir(), 'canvas-via-elanous-'));
    const saveDir = join(dir, 'studio-out');
    const weavePath = join(dir, 'booth-elanous.yaml');
    const layoutPath = join(dir, 'booth-elanous' + canvasPolicy.weave.layout_suffix);
    const glb = fixtureGlb('nurion');
    const prompt = `nurion-elanous-${ctx.seed}`;
    const headline = `누리온 위브 ${ctx.seed}`;
    const bearerToken = crypto.randomUUID();
    const baseUrl = 'http://' + grant.relay.bind;

    setElanousConfigDir(dir);
    resetUserConfig();

    let imageCalls = 0;
    let gen3dCalls = 0;
    let holdGen3d = false;
    let releaseGen3d = Promise.withResolvers<void>();
    let nextImagePngB64 = imagePngB64;
    const gen3dInputs: string[] = [];

    const relay = Bun.serve({
      hostname: grant.relay.bind, port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/me')) return Response.json({ badge: { left: '$1' } });
        if (url.pathname.endsWith('/images')) {
          imageCalls++;
          return Response.json({ data: [{ b64_json: nextImagePngB64 }] });
        }
        if (url.pathname.endsWith('/run')) {
          const body = await request.json() as { job: string; input?: { image_b64?: string } };
          if (body.job === studio.seat_jobs[0].id) {
            gen3dCalls++;
            gen3dInputs.push(String(body.input?.image_b64 ?? ''));
            if (holdGen3d) await releaseGen3d.promise;
            return Response.json({ output: { modelUrl: new URL('/result.glb', url).href }, left: '$0.80' });
          }
          return Response.error();
        }
        if (url.pathname === '/result.glb') return new Response(new Uint8Array(glb));
        return Response.error();
      },
    });

    let externalRelease = Promise.withResolvers<void>();
    try {
      await writeFile(join(dir, 'config.json'), JSON.stringify({ operator: { enabled: true } }));
      await writeFile(localNexusTokenPath(dir), bearerToken, { mode: 0o600 });
      const seats = seatsFile(dir);
      await mkdir(dirname(seats), { recursive: true });
      await writeFile(seats, JSON.stringify({
        seats: [{ relay: relay.url.origin, token: 'fixture', llm: true, jobs: [studio.seat_jobs[0].id] }],
      }));

      // Saved seven-card canvas with one outside-namespace node (video slot replaced by elanous.share@1, row 2 leftmost).
      const baseCanvas = createCanvas();
      const saved = canvasToWeave(baseCanvas, { id: 'nurion-elanous', purpose: 'fixture' });
      if (!('yaml' in saved)) throw new Error('fixture');
      const graph = parse(saved.yaml);
      const externalNode = graph.nodes.find((n: { id: string }) => n.id === 'video');
      externalNode.requires = externalContract;
      await writeFile(weavePath, stringify(graph));
      const videoCard = baseCanvas.cards.find(c => c.id === 'video')!;
      const promptCard = baseCanvas.cards.find(c => c.id === 'prompt')!;
      const layoutNodes: Record<string, { x: number; y: number }> = Object.fromEntries(
        baseCanvas.cards.map(c => [c.id, { x: c.x, y: c.y }]),
      );
      layoutNodes.video = { x: promptCard.x, y: videoCard.y };
      await writeFile(layoutPath, stringifyGraphLayoutYaml({
        apiVersion: GRAPH_LAYOUT_API_VERSION,
        graph: 'nurion-elanous',
        nodes: layoutNodes,
      }, baseCanvas.cards.map(c => c.id)));

      // Real in-memory Atelier app (shared by daemon bridge and shell appCommand).
      const studioIpc = new EventEmitter();
      const studioContents = { send: (channel: string, ...args: unknown[]) => { studioIpc.emit(channel, ...args); } };
      const bridge: Pick<Gen3dBridge, 'onStudioCommand' | 'replyStudioCommand'> & Pick<Gen3dBridge, 'onStudioCommandCancel'> = {
        onStudioCommand: callback => { studioIpc.on('elanous:studio-command:run', callback); },
        onStudioCommandCancel: callback => { studioIpc.on('elanous:studio-command:cancel', callback); },
        replyStudioCommand: (id, result) => { studioIpc.emit('elanous:studio-command:reply', { sender: studioContents }, id, result); },
      };
      const studioPolicy = boothStudioPolicy();
      let studioState = initialStudioState(studioPolicy);
      let props = initialPropState();
      let pictureSeq = 0;
      const paintContext = {
        font: '', fillStyle: '', globalAlpha: 1, textAlign: 'center', textBaseline: 'middle',
        scale() {}, translate() {}, fillRect() {}, strokeRect() {}, setLineDash() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        fillText() {},
      };
      registerStudioCommandApply(bridge, {
        policy: studioPolicy,
        state: () => studioState,
        props: () => props,
        dispatch: action => { studioState = studioReducer(studioState, action, studioPolicy); },
        propAction: action => {
          const result = handlePropEvent({ type: 'booth.prop.requested', action }, props, studioState.dims);
          props = result.state;
          return result;
        },
        parseProp: async (bytes): Promise<{ bounds: PropBounds; faces: number }> => {
          assert.deepEqual(Buffer.from(bytes), glb);
          return { bounds: { min: [0, -0.25, 0], max: [0.5, 0.25, 0.25] }, faces: 1 };
        },
        measureProp: m => m,
        attachProp() {},
        disposeProp() {},
        addPictures: async files => {
          const id = `panel-asset-${++pictureSeq}`;
          studioState = studioReducer(
            studioState,
            { type: 'add-asset', asset: { id, name: files[0]?.name ?? 'panel.png', widthPx: 1, heightPx: 1 } },
            studioPolicy,
          );
          return [id];
        },
        brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => false, supportsHangul: () => false } }),
        measure: (text, font) => Array.from(text).length * Number(font.match(/(\d+)px/u)?.[1] ?? 16),
        canvas: () => ({ width: 0, height: 0, getContext: () => paintContext }) as unknown as HTMLCanvasElement,
        canvasBlob: async () => new Blob([panelPng], { type: 'image/png' }),
        renderPng: async (_view?: BoothExportView) => new Blob([renderPng], { type: 'image/png' }),
        say() {},
      });

      const windowHandler = createStudioWindowHandler({
        ipc: studioIpc,
        contents: async () => studioContents,
        saveDir,
      });
      const placedAssets: string[] = [];
      const appCommand = (request: { id: string; args: Record<string, unknown> }, locale: 'en' | 'ko', signal?: AbortSignal) => {
        if (request.id === 'booth.place') placedAssets.push(String(request.args.asset ?? ''));
        return runStudioAppCommand(windowHandler, request, locale, undefined, signal);
      };

      const externalCalls: string[] = [];
      const externalGen3dInputs: unknown[] = [];
      const externalGen3dGlbPath = join(dir, 'external-gen3d.glb');
      await writeFile(externalGen3dGlbPath, glb);
      let waitExternalRunning = false;
      let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
        id: externalContract, input: { type: 'object' }, output: { type: 'object' },
      });
      registry = registerGraphCapabilityContract(registry, {
        id: externalGen3dContract, input: { type: 'object' }, output: { type: 'object' },
      });
      let capabilityProviders = registerGraphCapabilityProviderDeclaration(registry, {
        id: 'elanous-share', tier: 'free', provides: [externalContract],
        async invoke({ nodeId }) {
          externalCalls.push(nodeId);
          if (waitExternalRunning) await externalRelease.promise;
          return { ok: true, outcome: 'ok', result: { left: 'shared' }, costUsd: 0 };
        },
      });
      capabilityProviders = registerGraphCapabilityProviderDeclaration(capabilityProviders, {
        id: 'elanous-gen3d', tier: 'free', provides: [externalGen3dContract],
        async invoke({ nodeId, input }) {
          externalCalls.push(nodeId);
          externalGen3dInputs.push(input);
          return { ok: true, outcome: 'ok', result: { glb_path: externalGen3dGlbPath, left: 'external-3d' }, costUsd: 0 };
        },
      });
      const nexusState = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const nexusOpts = {
        capabilityProviders,
        state: nexusState,
        registry: new TabRegistry(nexusState),
        eventBus: new NexusEventBus(),
        metaApi: { bearerToken, noAuth: false },
      };

      const daemonPlacedAssets: string[] = [];
      const doorFetch = async (url: string, init: RequestInit) => canvasAppBridge.run({
        home: dir,
        ownerExecutable: process.execPath,
        async launch(_, [, path]) {
          const request = await readStudioJson(path) as { id: string; args: Record<string, unknown>; locale: 'en' | 'ko' };
          if (request.id === 'booth.place') daemonPlacedAssets.push(String(request.args.asset ?? ''));
          const reply = await runStudioAppCommand(windowHandler, request, request.locale);
          await writeStudioJson(studioResultPath(path), reply);
        },
      }, async () => (await routeRequest(new Request(url, init), nexusOpts, {} as never, null, createDevProxyRuntimeRef()))!);

      const fastPolicy = { ...elanousPolicy, poll_ms: 5 };

      function openCanvasHost(
        elanous: Parameters<typeof canvasWindow>[0]['elanous'],
        onRender?: (root: HTMLElement, snapshot: Snapshot) => void,
        opts?: { locale?: 'ko' | 'en'; openFiles?: () => string },
      ) {
        const hostLocale = opts?.locale ?? 'ko';
        const { document, Event } = parseHTML('<html><body><div></div></body></html>');
        const root = document.querySelector('div')!;
        const ipcMain = new EventEmitter();
        const mainFrame = { url: '' };
        let state!: Snapshot;
        let pending: Promise<void> = Promise.resolve();
        const render = mountCanvas(root, (...args) => { pending = send(...args); });
        const webContents = Object.assign(new EventEmitter(), {
          mainFrame, setWindowOpenHandler() {},
          send(_: string, snapshot: Snapshot) {
            state = structuredClone(snapshot);
            render(state);
            onRender?.(root, state);
          },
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
            showOpenDialog: async () => ({ canceled: false, filePaths: [opts?.openFiles?.() ?? weavePath] }),
          },
          locale: () => hostLocale,
          session: () => ({ seatsPath: seats, badges: async () => [] }),
          thumbnail: () => 'data:image/png;base64,' + panelPng.toString('base64'),
          appCommand,
          elanous,
        } as unknown as Parameters<typeof canvasWindow>[0])();
        const send = async (...args: unknown[]) =>
          ipcMain.listeners('canvas:action')[0]({ sender: webContents, senderFrame: mainFrame }, ...args);
        const click = async (key: string) => {
          const button = Array.from(root.querySelectorAll('button')).find(b => b.textContent === t(hostLocale, 'canvas.' + key));
          assert.ok(button && !button.disabled, key);
          button.click();
          await pending;
        };
        return { root, Event, send, click, render, state: () => state };
      }

      // 1. Daemon present: chip = Elanous, external node shows progress bar while running and reaches done.
      let sawExternalRunningProgress = false;
      let sawExternalRunningWithoutPendingBadge = false;
      waitExternalRunning = true;
      externalRelease = Promise.withResolvers<void>();
      const daemonHost = openCanvasHost({
        policy: fastPolicy,
        locate: async () => baseUrl,
        readCredential: () => bearerToken,
        fetchImpl: doorFetch,
      }, (root, snap) => {
        const extEl = root.querySelector('article[data-id="video"]');
        if (snap.model.cards.find(c => c.id === 'video')?.state === 'running' && extEl) {
          sawExternalRunningProgress = Boolean(extEl.querySelector('progress'));
          sawExternalRunningWithoutPendingBadge = extEl.querySelector('span')?.textContent !== t('ko', 'canvas.elanous.external.pending');
          externalRelease.resolve();
        }
      });
      await daemonHost.send('init');
      await daemonHost.click('weaveOpen');
      assert.equal(daemonHost.state().model.cards.length, 7);
      await daemonHost.send('input', prompt);
      const panelInput1 = daemonHost.root.querySelector<HTMLInputElement>('article[data-id="panel"] input');
      assert.ok(panelInput1);
      panelInput1.value = headline;
      panelInput1.dispatchEvent(new daemonHost.Event('input', { bubbles: true }));
      await daemonHost.click('all');

      assert.equal(sawExternalRunningProgress, true, 'external node must show progress bar while running');
      assert.equal(sawExternalRunningWithoutPendingBadge, true, 'external node must not keep pending badge while running');
      assert.equal(daemonHost.state().runPath, 'elanous');
      const elanousChip = daemonHost.root.querySelector<HTMLElement>('header [data-run-path="elanous"]');
      const elanousStatusDot = daemonHost.root.querySelector<HTMLElement>('footer [data-status-dot="elanous"]');
      assert.ok(elanousChip && elanousStatusDot, 'elanous chip and matching status dot must render');
      assert.equal(elanousChip.textContent, t('ko', 'canvas.elanous.chip.elanous'));
      assert.equal(
        elanousChip.querySelector<HTMLElement>('.dot')?.style.background,
        elanousStatusDot.style.background,
      );
      assert.deepEqual(
        daemonHost.state().model.cards.map(c => c.state),
        ['done', 'done', 'done', 'done', 'done', 'done', 'done'],
      );
      const extDoneEl = daemonHost.root.querySelector('article[data-id="video"]');
      assert.equal(extDoneEl?.querySelector('span')?.textContent, t('ko', 'canvas.done'));
      assert.equal(extDoneEl?.querySelector('.external-namespace')?.textContent, t('ko', 'canvas.elanous.external.namespace'));
      assert.deepEqual(externalCalls, ['video']);

      // 2. Daemon absent: chip = Shell with tooltip, studio cards complete in shell, external node keeps pending badge.
      waitExternalRunning = false;
      const shellHost = openCanvasHost({
        policy: fastPolicy,
        locate: async () => null,
      });
      await shellHost.send('init');
      await shellHost.click('weaveOpen');
      await shellHost.send('input', prompt);
      const panelInput2 = shellHost.root.querySelector<HTMLInputElement>('article[data-id="panel"] input');
      assert.ok(panelInput2);
      panelInput2.value = headline;
      panelInput2.dispatchEvent(new shellHost.Event('input', { bubbles: true }));
      await shellHost.click('all');

      assert.equal(shellHost.state().runPath, 'shell');
      const shellChip = shellHost.root.querySelector<HTMLElement>('header [data-run-path="shell"]');
      const shellStatusDot = shellHost.root.querySelector<HTMLElement>('footer [data-status-dot="shell"]');
      assert.ok(shellChip && shellStatusDot, 'shell chip and matching status dot must render');
      assert.equal(shellChip.textContent, t('ko', 'canvas.elanous.chip.shell'));
      assert.equal(shellChip.title, t('ko', 'canvas.elanous.chip.shellTip'));
      assert.equal(
        shellChip.querySelector<HTMLElement>('.dot')?.style.background,
        shellStatusDot.style.background,
      );
      assert.deepEqual(
        shellHost.state().model.cards.map(c => c.state),
        ['done', 'done', 'done', 'done', 'done', 'done', 'pending'],
      );
      assert.equal(
        shellHost.root.querySelector('article[data-id="video"] span')?.textContent,
        t('ko', 'canvas.elanous.external.pending'),
      );

      // 3. Daemon drops mid-run: chip turns Lost, shell continues from first unfinished card, done cards are never re-run.
      const imagesBeforeDrop = imageCalls;
      const gen3dBeforeDrop = gen3dCalls;
      const gen3dInputsBeforeDrop = gen3dInputs.length;
      const placedBeforeDrop = placedAssets.length;
      const dropImagePngB64 = panelPng.toString('base64');
      nextImagePngB64 = dropImagePngB64;
      holdGen3d = true;
      releaseGen3d = Promise.withResolvers<void>();
      let shouldDrop = false;
      let deleteSent = false;
      const lostHost = openCanvasHost({
        policy: fastPolicy,
        locate: async () => baseUrl,
        readCredential: () => bearerToken,
        async fetchImpl(url, init) {
          if (init.method === 'DELETE') {
            deleteSent = true;
            holdGen3d = false;
            releaseGen3d.resolve();
            return doorFetch(url, init);
          }
          if (shouldDrop) throw new Error('dropped');
          return doorFetch(url, init);
        },
      }, (_root, snap) => {
        if (snap.model.cards.find(c => c.id === 'gen3d')?.state === 'running' && snap.runPath === 'elanous') {
          shouldDrop = true;
        }
      });
      await lostHost.send('init');
      await lostHost.click('weaveOpen');
      await lostHost.send('input', prompt);
      const panelInput3 = lostHost.root.querySelector<HTMLInputElement>('article[data-id="panel"] input');
      assert.ok(panelInput3);
      panelInput3.value = headline;
      panelInput3.dispatchEvent(new lostHost.Event('input', { bubbles: true }));
      await lostHost.click('all');
      nextImagePngB64 = imagePngB64;

      const imagesOnDropRun = imageCalls - imagesBeforeDrop;
      const gen3dDeltaOnDrop = gen3dCalls - gen3dBeforeDrop;
      const dropGen3dInputs = gen3dInputs.slice(gen3dInputsBeforeDrop);
      const dropGen3dCard = lostHost.state().model.cards.find(c => c.id === 'gen3d');
      const dropPlacementCard = lostHost.state().model.cards.find(c => c.id === 'placement');
      const dropPanelCard = lostHost.state().model.cards.find(c => c.id === 'panel');
      const dropRenderCard = lostHost.state().model.cards.find(c => c.id === 'render');
      assert.equal(deleteSent, true, 'dropped daemon run must send DELETE');
      assert.equal(imagesOnDropRun, 1, 'done image card must not be re-run after daemon drop');
      assert.equal(gen3dDeltaOnDrop, 2, 'gen3d must run once in daemon before drop and once in shell on resume');
      assert.equal(dropGen3dInputs.at(-1), dropImagePngB64, 'shell gen3d must consume the exact PNG produced by daemon image card');
      assert.equal(placedAssets.length, placedBeforeDrop + 1, 'shell placement must run once after shell gen3d');
      assert.equal(
        basename(placedAssets.at(-1)!),
        dropGen3dCard?.output?.path,
        'placement must consume the exact GLB produced by shell gen3d',
      );
      assert.ok(dropPlacementCard?.output?.left, 'placement output must record placed wall/size');
      assert.ok(dropPanelCard?.output?.path, 'panel output must record generated PNG');
      assert.ok(dropRenderCard?.output?.path, 'render output must record rendered PNG');
      assert.equal(lostHost.state().runPath, 'lost');
      const lostChip = lostHost.root.querySelector<HTMLElement>('header [data-run-path="lost"]');
      const lostStatusDot = lostHost.root.querySelector<HTMLElement>('footer [data-status-dot="lost"]');
      const lostNote = lostHost.root.querySelector<HTMLElement>('header [data-run-path-note="lost"]');
      assert.ok(lostChip && lostStatusDot && lostNote, 'lost chip, note and matching status dot must render');
      assert.equal(lostChip.textContent, t('ko', 'canvas.elanous.chip.lost'));
      assert.equal(lostNote.textContent, t('ko', 'canvas.elanous.chip.lostNote'));
      assert.equal(
        lostChip.querySelector<HTMLElement>('.dot')?.style.background,
        lostStatusDot.style.background,
      );
      assert.deepEqual(
        lostHost.state().model.cards.map(c => c.state),
        ['done', 'done', 'done', 'done', 'done', 'done', 'pending'],
      );
      assert.equal(
        lostHost.root.querySelector('article[data-id="video"] span')?.textContent,
        t('ko', 'canvas.elanous.external.pending'),
      );

      // 4. Photo input + daemon present: chip = Elanous, image skipped, gen3d through external node done via daemon.
      const photoPath = join(dir, 'nurion-photo.png');
      await writeFile(photoPath, renderPng);
      const imagesBeforePhoto = imageCalls;
      const gen3dBeforePhoto = gen3dCalls;
      const gen3dInputsBeforePhoto = gen3dInputs.length;
      const externalBeforePhoto = externalCalls.length;
      let photoDialogFile = weavePath;
      let photoLocateCalls = 0;
      const photoHost = openCanvasHost({
        policy: fastPolicy,
        locate: async () => { photoLocateCalls++; return baseUrl; },
        readCredential: () => bearerToken,
        fetchImpl: doorFetch,
      }, undefined, { openFiles: () => photoDialogFile });
      await photoHost.send('init');
      await photoHost.click('weaveOpen');
      photoDialogFile = photoPath;
      await photoHost.click('upload');
      const panelInput4 = photoHost.root.querySelector<HTMLInputElement>('article[data-id="panel"] input');
      assert.ok(panelInput4);
      panelInput4.value = headline;
      panelInput4.dispatchEvent(new photoHost.Event('input', { bubbles: true }));
      await photoHost.click('all');

      const photoImageCalls = imageCalls - imagesBeforePhoto;
      const photoGen3dCalls = gen3dCalls - gen3dBeforePhoto;
      assert.notEqual(photoLocateCalls, 0, 'photo-input full run must probe findElanous');
      assert.equal(photoHost.state().runPath, 'elanous', 'photo-input full run with daemon must show Elanous chip');
      assert.equal(photoImageCalls, 0, 'photo-input daemon run must not generate a new image');
      assert.equal(photoGen3dCalls, 1, 'photo-input daemon run must execute gen3d once via daemon');
      assert.equal(
        gen3dInputs.slice(gen3dInputsBeforePhoto)[0],
        renderPng.toString('base64'),
        'daemon gen3d must consume the exact local photo file via $input.image.png_path',
      );
      assert.equal(externalCalls.length, externalBeforePhoto + 1, 'photo-input daemon run must also complete external card');
      assert.deepEqual(
        photoHost.state().model.cards.map(c => c.state),
        ['done', 'done', 'done', 'done', 'done', 'done', 'done'],
      );
      const photoChip = photoHost.root.querySelector<HTMLElement>('header [data-run-path="elanous"]');
      const photoDot = photoHost.root.querySelector<HTMLElement>('footer [data-status-dot="elanous"]');
      assert.ok(photoChip && photoDot, 'photo run must render elanous chip and matching status dot');
      assert.equal(photoChip.textContent, t('ko', 'canvas.elanous.chip.elanous'));
      assert.equal(photoChip.querySelector<HTMLElement>('.dot')?.style.background, photoDot.style.background);

      // 4b. Photo input + external 3D (gen3d) card: daemon run succeeds via nexus door and receives external node result.
      const externalGen3dWeavePath = join(dir, 'booth-elanous-external-gen3d.yaml');
      const externalGen3dGraph = parse(saved.yaml);
      externalGen3dGraph.nodes.find((n: { id: string }) => n.id === 'gen3d').requires = externalGen3dContract;
      externalGen3dGraph.nodes.find((n: { id: string }) => n.id === 'video').requires = externalContract;
      await writeFile(externalGen3dWeavePath, stringify(externalGen3dGraph));
      const imagesBeforeExt3d = imageCalls;
      const gen3dBeforeExt3d = gen3dCalls;
      const daemonPlacedBeforeExt3d = daemonPlacedAssets.length;
      let ext3dDialogFile = externalGen3dWeavePath;
      const photoExt3dHost = openCanvasHost({
        policy: fastPolicy,
        locate: async () => baseUrl,
        readCredential: () => bearerToken,
        fetchImpl: doorFetch,
      }, undefined, { openFiles: () => ext3dDialogFile });
      await photoExt3dHost.send('init');
      await photoExt3dHost.click('weaveOpen');
      ext3dDialogFile = photoPath;
      await photoExt3dHost.click('upload');
      const panelInput4b = photoExt3dHost.root.querySelector<HTMLInputElement>('article[data-id="panel"] input');
      assert.ok(panelInput4b);
      panelInput4b.value = headline;
      panelInput4b.dispatchEvent(new photoExt3dHost.Event('input', { bubbles: true }));
      await photoExt3dHost.click('all');

      assert.equal(photoExt3dHost.state().runPath, 'elanous', 'photo + external gen3d run must stay on Elanous path');
      assert.equal(imageCalls - imagesBeforeExt3d, 0, 'photo + external gen3d must skip image generation');
      assert.equal(gen3dCalls - gen3dBeforeExt3d, 0, 'external gen3d must execute via daemon capability, not studio relay');
      assert.equal(externalGen3dInputs.length, 1, 'external gen3d capability must be invoked once');
      assert.equal(
        (externalGen3dInputs[0] as { image_path?: string } | undefined)?.image_path,
        photoPath,
        'external gen3d must receive the local photo path via rewritten run input reference',
      );
      const extGen3dCard = photoExt3dHost.state().model.cards.find(c => c.id === 'gen3d');
      assert.equal(extGen3dCard?.state, 'done', 'external gen3d card must finish done');
      assert.equal(extGen3dCard?.output?.path, basename(externalGen3dGlbPath), 'external gen3d card must receive glb output path');
      assert.equal(extGen3dCard?.output?.left, 'external-3d', 'external gen3d card must receive external result metadata');
      assert.equal(daemonPlacedAssets.length, daemonPlacedBeforeExt3d + 1, 'studio placement must follow external gen3d output via daemon');
      assert.equal(daemonPlacedAssets.at(-1), externalGen3dGlbPath, 'studio placement must receive glb produced by external gen3d');
      assert.deepEqual(
        photoExt3dHost.state().model.cards.map(c => c.state),
        ['done', 'done', 'done', 'done', 'done', 'done', 'done'],
      );

      // 5. Policy off: zero daemon probes, shell chip, studio cards done, external stays pending.
      let policyOffProbeCalls = 0;
      const offHost = openCanvasHost({
        policy: { ...fastPolicy, enabled: false },
        locate: async () => { policyOffProbeCalls++; return baseUrl; },
      });
      await offHost.send('init');
      await offHost.click('weaveOpen');
      await offHost.send('input', prompt);
      const panelInput5 = offHost.root.querySelector<HTMLInputElement>('article[data-id="panel"] input');
      assert.ok(panelInput5);
      panelInput5.value = headline;
      panelInput5.dispatchEvent(new offHost.Event('input', { bubbles: true }));
      await offHost.click('all');
      assert.equal(policyOffProbeCalls, 0, 'policy off must not probe daemon');
      assert.equal(offHost.state().runPath, 'shell');
      assert.deepEqual(
        offHost.state().model.cards.map(c => c.state),
        ['done', 'done', 'done', 'done', 'done', 'done', 'pending'],
      );

      // 6. Locale switch en <-> ko: chip label, tooltip, lost note, and status dot match across all 3 runPaths.
      const baseSnap = lostHost.state();
      for (const pathKind of ['elanous', 'shell', 'lost'] as const) {
        for (const loc of ['en', 'ko'] as const) {
          lostHost.render({ ...baseSnap, locale: loc, runPath: pathKind });
          const chip = lostHost.root.querySelector<HTMLElement>(`header [data-run-path="${pathKind}"]`);
          const dot = lostHost.root.querySelector<HTMLElement>(`footer [data-status-dot="${pathKind}"]`);
          assert.ok(chip && dot, `chip and status dot must render for ${pathKind}/${loc}`);
          assert.equal(chip.textContent, t(loc, 'canvas.elanous.chip.' + pathKind));
          assert.equal(dot.title, t(loc, 'canvas.elanous.chip.' + pathKind));
          assert.equal(chip.querySelector<HTMLElement>('.dot')?.style.background, dot.style.background);
          if (pathKind === 'shell') {
            assert.equal(chip.title, t(loc, 'canvas.elanous.chip.shellTip'));
          } else if (pathKind === 'lost') {
            assert.equal(chip.title, t(loc, 'canvas.elanous.chip.lostNote'));
            assert.equal(
              lostHost.root.querySelector<HTMLElement>('header [data-run-path-note="lost"]')?.textContent,
              t(loc, 'canvas.elanous.chip.lostNote'),
            );
          }
        }
      }

      ctx.recorder.event('desktop.check', {
        daemonStates: daemonHost.state().model.cards.map(c => c.state),
        shellStates: shellHost.state().model.cards.map(c => c.state),
        lostStates: lostHost.state().model.cards.map(c => c.state),
        photoDaemonStates: photoHost.state().model.cards.map(c => c.state),
        photoExt3dDaemonStates: photoExt3dHost.state().model.cards.map(c => c.state),
        policyOffStates: offHost.state().model.cards.map(c => c.state),
        sawExternalRunningProgress,
        imagesOnDropRun,
        gen3dDeltaOnDrop,
        deleteSent,
        policyOffProbeCalls,
        photoLocateCalls,
        photoImageCalls,
        photoGen3dCalls,
        externalGen3dInputCount: externalGen3dInputs.length,
        gen3dCalls,
        externalCalls,
      });
      return { ok: true };
    } finally {
      holdGen3d = false;
      releaseGen3d.resolve();
      externalRelease.resolve();
      await relay.stop(true);
      if (previousDir) setElanousConfigDir(previousDir, previousSource);
      else resetElanousConfigDir();
      resetUserConfig();
      await rm(dir, { recursive: true, force: true });
    }
  },
}];
