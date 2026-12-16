import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { initialStudioState } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { initialPropState, propReducer } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { createCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { createRecoverHandleStore, weaveScopeHash } from '../../../../apps/desktop/src/atelier-canvas/canvas-recover-store.js';
import { canvasToWeave } from '../../../../apps/desktop/src/atelier-canvas/canvas-weave.js';
import { canvasWindow } from '../../../../apps/desktop/src/atelier-canvas/canvas-window.js';
import { mountCanvas, type Action, type Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import config from '../../../../graphs/policies/atelier-canvas.yaml';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import { FAKE_MESHY_GLB, FAKE_MESHY_JPEG, gen3dRecoveryFixture } from '../simkit/atelier-gen3d-recover.js';
import { recoveryFixture } from '../simkit/atelier-video-recover.js';
import type { SimWorldScenario } from '../types.js';

type DialogFiles = { open?: string; save?: string };

export function openPersistCanvasWindow(opts: {
  appPath: string;
  userData: string;
  seatsPath: string;
  locale?: 'ko' | 'en';
  dialog: DialogFiles;
  appCommand?: Parameters<typeof canvasWindow>[0]['appCommand'];
  thumbnail?: Parameters<typeof canvasWindow>[0]['thumbnail'];
  now?: () => number;
}) {
  const frames: Snapshot[] = [];
  const ipcMain = new EventEmitter();
  const lifecycle = new EventEmitter();
  const mainFrame = { url: '' };
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame,
    setWindowOpenHandler() {},
    send(_: string, frame: Snapshot) { frames.push(structuredClone(frame)); },
  });
  class Window {
    webContents = webContents;
    on = lifecycle.on.bind(lifecycle);
    isDestroyed() { return false; }
    async loadFile(path: string) { mainFrame.url = pathToFileURL(path).href; }
  }
  canvasWindow({
    dialog: {
      showOpenDialog: async () => opts.dialog.open ? { canceled: false, filePaths: [opts.dialog.open] } : { canceled: true, filePaths: [] },
      showSaveDialog: async () => opts.dialog.save ? { canceled: false, filePath: opts.dialog.save } : { canceled: true, filePath: undefined },
    },
    BrowserWindow: Window,
    ipcMain,
    app: {
      getAppPath: () => opts.appPath,
      getPath: () => opts.userData,
    },
    locale: () => opts.locale ?? 'ko',
    session: () => ({ seatsPath: opts.seatsPath, badges: async () => [] }),
    appCommand: opts.appCommand,
    thumbnail: opts.thumbnail,
    ...(opts.now ? { now: opts.now } : {}),
  } as unknown as Parameters<typeof canvasWindow>[0])();
  const [handle] = ipcMain.listeners('canvas:action');
  const send = async (action: Action, ...args: unknown[]) => handle({ sender: webContents, senderFrame: mainFrame }, action, ...args);
  return {
    frames,
    send,
    card(kind: 'video' | 'gen3d') { return frames.at(-1)!.model.cards.find(c => c.kind === kind)!; },
    close() { lifecycle.emit('closed'); },
    listenerCount() { return ipcMain.listenerCount('canvas:action'); },
  };
}

export async function deleteVideoFromCanvas(win: ReturnType<typeof openPersistCanvasWindow>) {
  const { document, window } = parseHTML('<html><body><div></div></body></html>');
  const root = document.querySelector('div')!;
  let action: Promise<unknown> | undefined;
  const render = mountCanvas(root, (...args) => { action = win.send(...args); });
  render(win.frames.at(-1)!);
  const stage = root.querySelector('main')!;
  const video = root.querySelector<HTMLElement>('article[data-id="video"]')!;
  stage.setPointerCapture = () => {};
  stage.onpointerdown!({ target: video } as unknown as PointerEvent);
  stage.onpointerup!({ type: 'pointerup' } as PointerEvent);
  await action;
  render(win.frames.at(-1)!);
  const selected = root.querySelector<HTMLElement>('article.active[data-id="video"]')!;
  selected.dispatchEvent(Object.assign(new window.Event('keydown', { bubbles: true }), { key: 'Delete' }));
  await action;
}

function writeWeave(path: string, id: string) {
  const pair = canvasToWeave(createCanvas(), { id, purpose: `Test weave ${id}` });
  if ('refused' in pair) throw new Error(pair.refused);
  writeFileSync(path, pair.yaml);
  const layoutPath = path.replace(/\.yaml$/, '') + config.weave.layout_suffix;
  writeFileSync(layoutPath, pair.layoutYaml);
  return { path, layoutPath };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-RECOVER-HANDLE-PERSIST',
  title: 'Persist recoverable paid video and 3D handles across canvas window close and reopen',
  async run(ctx) {
    const base = join(ctx.universeRoot, 'recover-handle-persist');
    const videoRoot = join(base, 'video');
    const videoUserData = join(videoRoot, 'user-data');
    const gen3dRoot = join(base, 'gen3d');
    const gen3dUserData = join(gen3dRoot, 'user-data');
    mkdirSync(videoUserData, { recursive: true });
    mkdirSync(gen3dUserData, { recursive: true });

    const videoFixture = recoveryFixture('cap', { root: videoRoot });
    let videoRuns = 0;
    const videoRecoverIds: string[] = [];
    const videoRelay = Bun.serve({
      hostname: grant.relay.bind,
      port: 0,
      async fetch(request) {
        const body = request.method === 'POST' ? await request.text() : undefined;
        const { pathname } = new URL(request.url);
        if (body && pathname === '/v1/grant/run') videoRuns++;
        if (body && pathname === '/v1/grant/recover') videoRecoverIds.push(JSON.parse(body).request_id);
        return videoFixture.fetch(request.url, { method: request.method, headers: request.headers, body });
      },
    });

    const gen3dFixture = gen3dRecoveryFixture({ root: gen3dRoot });
    let gen3dRuns = 0;
    const gen3dRecoverIds: string[] = [];
    const placements: string[] = [];
    let booth = initialPropState();
    const floor = initialStudioState().dims;
    const expectedPlacements = config.cards.filter((card: { kind: string }) => card.kind === 'placement').length;
    const gen3dRelay = Bun.serve({
      hostname: grant.relay.bind,
      port: 0,
      async fetch(request) {
        const body = request.method === 'POST' ? await request.text() : undefined;
        const { pathname } = new URL(request.url);
        if (pathname === '/v1/grant/run') gen3dRuns++;
        if (body && pathname === '/v1/grant/recover') gen3dRecoverIds.push(JSON.parse(body).request_id);
        return gen3dFixture.fetch(request.url, { method: request.method, headers: request.headers, body });
      },
    });

    try {
      // --- Flow 1: Video paid handle survives close -> reopen on same weave ---
      const videoSeats = join(videoRoot, 'seats.json');
      writeFileSync(videoSeats, JSON.stringify({ seats: [{ ...videoFixture.owner, relay: videoRelay.url.origin }] }));
      const renderPng = join(videoRoot, 'render.png');
      writeFileSync(renderPng, Buffer.from(videoFixture.input.image_b64, 'base64'));
      const weaveA = writeWeave(join(videoRoot, 'weave-a.yaml'), 'weave-a');
      const weaveB = writeWeave(join(videoRoot, 'weave-b.yaml'), 'weave-b');

      const vDialog: DialogFiles = { open: weaveA.path, save: weaveA.path };
      const vOpts = {
        appPath: videoRoot,
        userData: videoUserData,
        seatsPath: videoSeats,
        dialog: vDialog,
        appCommand: async () => ({ png_path: renderPng }),
        thumbnail: () => 'data:image/png;base64,' + videoFixture.input.image_b64,
      };

      const vWin1 = openPersistCanvasWindow(vOpts);
      await vWin1.send('init');
      await vWin1.send('weave-open');
      await vWin1.send('input', 'Nurion');
      await vWin1.send('disconnect', 'panel', 'render');
      await vWin1.send('select', 'video');
      await vWin1.send('selected');
      const videoInitial = vWin1.card('video').state;
      await vWin1.send('undo');
      await vWin1.send('weave-save');
      const videoCost = videoFixture.cost();
      const videoLedger = JSON.stringify(videoFixture.ledger());
      const storePath = join(videoUserData, 'atelier-canvas-recover.json');
      const storeModeOk = existsSync(storePath) && (process.platform === 'win32' || (statSync(storePath).mode & 0o777) === 0o600);
      const weaveClean = ![weaveA.path, weaveA.layoutPath].some(f => /request_id|requestId|\breq\b/.test(readFileSync(f, 'utf8')));
      vWin1.close();
      const vDetached = vWin1.listenerCount() === 0;

      // Reopen a brand new canvas window instance sharing only userData.
      const vWin2 = openPersistCanvasWindow(vOpts);
      await vWin2.send('init');
      await vWin2.send('weave-open');
      const beforeSwitch = vWin2.card('video').state;
      vDialog.open = weaveB.path;
      await vWin2.send('weave-open');
      const otherWeaveIsolated = beforeSwitch === 'recoverable' && vWin2.card('video').state !== 'recoverable';
      vDialog.open = weaveA.path;
      await vWin2.send('weave-open');
      const videoReopened = vWin2.card('video').state;

      videoFixture.calls.status = 'completed';
      const { document: vDoc } = parseHTML('<html><body><div></div></body></html>');
      const vRootEl = vDoc.querySelector('div')!;
      let vAction: Promise<unknown> | undefined;
      const vRender = mountCanvas(vRootEl, (...args) => { vAction = vWin2.send(...args); });
      vRender(vWin2.frames.at(-1)!);
      vRootEl.querySelector<HTMLButtonElement>('article.recoverable button')?.click();
      await vAction;
      vRender(vWin2.frames.at(-1)!);
      const videoFinal = vWin2.card('video').state;
      const videoFile = vWin2.card('video').output?.path;
      const videoSaved = !!videoFile?.endsWith('.mp4')
        && readFileSync(join(videoUserData, config.output_folder, videoFile), 'utf8') === 'fixture movie';
      const videoUnchanged = videoCost > 0 && videoCost === videoFixture.cost()
        && videoLedger === JSON.stringify(videoFixture.ledger()) && videoRuns === 1 && videoFixture.calls.submits === 1;
      const allVideoFrames = [...vWin1.frames, ...vWin2.frames];
      const videoFramesPrivate = !/request_id|requestId|"req"|poll-timeout/.test(JSON.stringify(allVideoFrames))
        && videoFixture.secretFree(allVideoFrames);
      vWin2.close();

      // Reopen a third time: recovered handle must be gone.
      const vWin3 = openPersistCanvasWindow(vOpts);
      await vWin3.send('init');
      vDialog.open = weaveA.path;
      await vWin3.send('weave-open');
      const videoClearedAfterRecover = vWin3.card('video').state === 'empty';
      vWin3.close();

      const store = createRecoverHandleStore({ userData: videoUserData });
      const weaveHash = weaveScopeHash(weaveB.path);
      store.save({ weaveHash, cardId: 'video', kind: 'video', requestId: 'fixture-delete' });
      vDialog.open = weaveB.path;
      const removal = openPersistCanvasWindow(vOpts);
      await removal.send('weave-open');
      const hadHandle = removal.card('video').state === 'recoverable';
      await deleteVideoFromCanvas(removal);
      const removed = hadHandle && !removal.card('video') && store.list(weaveHash).length === 0;
      await removal.send('weave-open');
      const videoDeleted = removed && removal.card('video').id === 'video' && removal.card('video').state === 'empty';
      ctx.recorder.event('canvas.recover.handle.delete', { videoDeleted });
      removal.close();

      // --- Flow 2: 3D paid handle survives close -> reopen on same weave ---
      const gen3dSeats = join(gen3dRoot, 'seats.json');
      writeFileSync(gen3dSeats, JSON.stringify({ seats: [{ ...gen3dFixture.owner, relay: gen3dRelay.url.origin }] }));
      const photoPath = join(gen3dRoot, 'nurion.jpg');
      writeFileSync(photoPath, FAKE_MESHY_JPEG);
      const weave3d = writeWeave(join(gen3dRoot, 'weave-3d.yaml'), 'weave-3d');

      const gDialog: DialogFiles = { open: weave3d.path, save: weave3d.path };
      const gOpts = {
        appPath: gen3dRoot,
        userData: gen3dUserData,
        seatsPath: gen3dSeats,
        dialog: gDialog,
        appCommand: async ({ id, args }: { id: string; args: Record<string, unknown> }) => {
          if (id !== 'booth.place' || typeof args.asset !== 'string') throw new Error('Unexpected command');
          placements.push(args.asset);
          const propId = 'nurion-' + placements.length;
          booth = propReducer(booth, {
            type: 'add', id: propId, name: args.asset, faces: 1,
            bounds: { min: [0, 0, 0], max: [1, 1, 1] },
          }, floor).state;
          return { id: propId, wall: 'back' };
        },
        thumbnail: () => 'data:image/jpeg;base64,' + FAKE_MESHY_JPEG.toString('base64'),
        now: gen3dFixture.now,
      };

      const gWin1 = openPersistCanvasWindow(gOpts);
      await gWin1.send('init');
      gDialog.open = weave3d.path;
      await gWin1.send('weave-open');
      gDialog.open = photoPath;
      await gWin1.send('photo');
      await gWin1.send('select', 'placement');
      await gWin1.send('selected');
      const gen3dInitial = gWin1.card('gen3d').state;
      const gen3dCost = gen3dFixture.cost();
      const gen3dLedger = JSON.stringify(gen3dFixture.ledger());
      gWin1.close();

      const gWin2 = openPersistCanvasWindow(gOpts);
      await gWin2.send('init');
      gDialog.open = weave3d.path;
      await gWin2.send('weave-open');
      const gen3dReopened = gWin2.card('gen3d').state;
      const beforeResume = booth.props.length;
      gen3dFixture.meshy.state.finish = 'SUCCEEDED';
      const { document: gDoc } = parseHTML('<html><body><div></div></body></html>');
      const gRootEl = gDoc.querySelector('div')!;
      let gAction: Promise<unknown> | undefined;
      const gRender = mountCanvas(gRootEl, (...args) => { gAction = gWin2.send(...args); });
      gRender(gWin2.frames.at(-1)!);
      gRootEl.querySelector<HTMLButtonElement>('article.recoverable button')?.click();
      await gAction;
      gRender(gWin2.frames.at(-1)!);
      const gen3dFinal = gWin2.card('gen3d').state;
      const afterResume = booth.props.length;
      await gWin2.send('recover', gWin2.card('gen3d').id);
      const afterRepeat = booth.props.length;
      const noDuplicates = beforeResume === 0 && afterResume === expectedPlacements && afterRepeat === afterResume
        && new Set(placements).size === placements.length;
      const gen3dPlaced = noDuplicates && placements.length === expectedPlacements && placements[0]!.endsWith('.glb')
        && readFileSync(placements[0]!).equals(FAKE_MESHY_GLB)
        && gWin2.frames.at(-1)!.model.cards.some(c => c.kind === 'placement' && c.state === 'done');
      const gen3dUnchanged = gen3dCost > 0 && gen3dCost === gen3dFixture.cost()
        && gen3dLedger === JSON.stringify(gen3dFixture.ledger())
        && gen3dRuns === 1 && gen3dFixture.meshy.calls.creates === 1;
      const allGen3dFrames = [...gWin1.frames, ...gWin2.frames];
      const gen3dFramesPrivate = gen3dRecoverIds.length === 1
        && !/request_id|requestId|poll-timeout/.test(JSON.stringify(allGen3dFrames))
        && !JSON.stringify(allGen3dFrames).includes(gen3dRecoverIds[0]!)
        && gen3dFixture.secretFree(allGen3dFrames);
      gWin2.close();

      const gWin3 = openPersistCanvasWindow(gOpts);
      await gWin3.send('init');
      gDialog.open = weave3d.path;
      await gWin3.send('weave-open');
      const gen3dClearedAfterRecover = gWin3.card('gen3d').state === 'empty';
      gWin3.close();

      const evidence = {
        videoInitial, videoReopened, videoFinal, videoSaved, videoUnchanged, videoFramesPrivate,
        videoClearedAfterRecover, videoDeleted, otherWeaveIsolated, storeModeOk, weaveClean, vDetached,
        gen3dInitial, gen3dReopened, gen3dFinal, gen3dPlaced, gen3dUnchanged, gen3dFramesPrivate,
        gen3dClearedAfterRecover, beforeResume, afterResume, afterRepeat, expectedPlacements, noDuplicates,
      };
      ctx.recorder.event('canvas.recover.handle.persist', evidence);
      const ok = videoInitial === 'recoverable' && videoReopened === 'recoverable' && videoFinal === 'done'
        && videoSaved && videoUnchanged && videoFramesPrivate && videoClearedAfterRecover
        && videoDeleted && otherWeaveIsolated && storeModeOk && weaveClean && vDetached
        && gen3dInitial === 'recoverable' && gen3dReopened === 'recoverable' && gen3dFinal === 'done'
        && gen3dPlaced && gen3dUnchanged && gen3dFramesPrivate && gen3dClearedAfterRecover;
      return ok
        ? { ok: true }
        : { ok: false, reason: 'recover-handle-persist', diff: JSON.stringify(evidence) };
    } finally {
      videoRelay.stop(true);
      videoFixture.close();
      gen3dRelay.stop(true);
      gen3dFixture.close();
    }
  },
}];
