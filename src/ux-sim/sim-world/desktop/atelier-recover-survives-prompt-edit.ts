import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { canvasPanelKinds } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { createRecoverHandleStore, weaveScopeHash } from '../../../../apps/desktop/src/atelier-canvas/canvas-recover-store.js';
import { mountCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import config from '../../../../graphs/policies/atelier-canvas.yaml';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import { FAKE_MESHY_GLB, FAKE_MESHY_JPEG, gen3dRecoveryFixture } from '../simkit/atelier-gen3d-recover.js';
import { recoveryFixture } from '../simkit/atelier-video-recover.js';
import type { SimWorldScenario } from '../types.js';
import { openPersistCanvasWindow } from './atelier-recover-handle-persist.js';

function mountRenderer(win: ReturnType<typeof openPersistCanvasWindow>) {
  const { document, window } = parseHTML('<html><body><div></div></body></html>');
  const root = document.querySelector('div')!;
  let pending: Promise<unknown> | undefined;
  const render = mountCanvas(root, (...args) => { pending = win.send(...args); });
  const sync = () => render(win.frames.at(-1)!);
  const flush = async () => {
    const current = pending;
    pending = undefined;
    await current;
    sync();
  };
  sync();
  return { document, window, root, sync, flush };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-RECOVER-SURVIVES-PROMPT-EDIT',
  title: 'Editing prompt, replacing photo, or changing panel keeps recoverable paid video and 3D cards intact',
  async run(ctx) {
    const base = join(ctx.universeRoot, 'recover-survives-prompt-edit');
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
      const nextPanelKind = canvasPanelKinds[1]!;

      // --- Flow 1: Timed-out paid video card survives prompt 1-char edit, photo replacement, and panel edits via real renderer ---
      const videoSeats = join(videoRoot, 'seats.json');
      writeFileSync(videoSeats, JSON.stringify({ seats: [{ ...videoFixture.owner, relay: videoRelay.url.origin }] }));
      const renderPng = join(videoRoot, 'render.png');
      writeFileSync(renderPng, Buffer.from(videoFixture.input.image_b64, 'base64'));
      const photoForVideo = join(videoRoot, 'nurion-photo.jpg');
      writeFileSync(photoForVideo, FAKE_MESHY_JPEG);

      const vWin = openPersistCanvasWindow({
        appPath: videoRoot,
        userData: videoUserData,
        seatsPath: videoSeats,
        dialog: { open: photoForVideo },
        appCommand: async () => ({ png_path: renderPng }),
        thumbnail: () => 'data:image/png;base64,' + videoFixture.input.image_b64,
      });
      const vStore = createRecoverHandleStore({ userData: videoUserData });
      await vWin.send('init');
      await vWin.send('input', 'Nurion');
      await vWin.send('disconnect', 'panel', 'render');
      await vWin.send('select', 'video');
      await vWin.send('selected');
      const videoInitial = vWin.card('video').state;
      const [videoHandle] = vStore.list(weaveScopeHash());
      const videoCost = videoFixture.cost();
      const videoLedger = JSON.stringify(videoFixture.ledger());

      const vUi = mountRenderer(vWin);
      // 1-char prompt edit through the real textarea oninput path.
      const vTextarea = vUi.root.querySelector<HTMLTextAreaElement>('textarea')!;
      vTextarea.value = 'Nurion!';
      vTextarea.oninput!({ isComposing: false } as InputEvent);
      await vUi.flush();
      const videoAfterPrompt = vWin.card('video').state;
      const renderResetOnPrompt = vWin.frames.at(-1)!.model.cards.find(c => c.kind === 'render')?.state === 'empty';
      const videoHandleAfterPrompt = vStore.list(weaveScopeHash())[0]?.requestId === videoHandle?.requestId;
      const videoRecoverBtnAfterPrompt = !!vUi.root.querySelector<HTMLButtonElement>('article[data-id="video"].recoverable button');

      // Press Run All through the real header primary button.
      vUi.root.querySelector<HTMLButtonElement>('header button.primary')!.click();
      await vUi.flush();
      const videoRunAllBlocked = vWin.frames.at(-1)?.error === t('ko', 'canvas.recoverFirst')
        && videoRuns === 1 && videoFixture.calls.submits === 1;

      // Replace photo through the real sidebar upload button.
      vUi.root.querySelector<HTMLButtonElement>('aside button')!.click();
      await vUi.flush();
      const videoAfterPhoto = vWin.card('video').state;

      // Change panel text and panel kind through the real panel card DOM controls.
      const vPanelInput = vUi.root.querySelector<HTMLInputElement>('article[data-id="panel"] input')!;
      vPanelInput.value = 'Nurion Showcase';
      vPanelInput.oninput!({ isComposing: false } as InputEvent);
      await vUi.flush();
      const vPanelSelect = vUi.root.querySelector<HTMLSelectElement>('article[data-id="panel"] select')!;
      const vOpt = Array.from(vPanelSelect.querySelectorAll('option')).find(o => o.value === nextPanelKind)!;
      vOpt.selected = true;
      vPanelSelect.dispatchEvent(new vUi.window.Event('change'));
      await vUi.flush();
      const videoAfterPanel = vWin.card('video').state;
      const videoHandleAfterAllEdits = vStore.list(weaveScopeHash())[0]?.requestId === videoHandle?.requestId;

      // Run All still blocked after photo + panel edits.
      vUi.root.querySelector<HTMLButtonElement>('header button.primary')!.click();
      await vUi.flush();
      const videoStillBlocked = vWin.frames.at(-1)?.error === t('ko', 'canvas.recoverFirst')
        && videoRuns === 1 && videoFixture.calls.submits === 1;

      // Click "Get it again" through the real recoverable card button.
      videoFixture.calls.status = 'completed';
      vUi.root.querySelector<HTMLButtonElement>('article[data-id="video"].recoverable button')?.click();
      await vUi.flush();
      const videoRecovered = vWin.card('video').state === 'done';
      const videoFile = vWin.card('video').output?.path;
      const videoSaved = !!videoFile?.endsWith('.mp4')
        && readFileSync(join(videoUserData, config.output_folder, videoFile), 'utf8') === 'fixture movie';
      const videoUnchanged = videoCost > 0 && videoCost === videoFixture.cost()
        && videoLedger === JSON.stringify(videoFixture.ledger())
        && videoRuns === 1 && videoFixture.calls.submits === 1 && videoRecoverIds.length === 1;
      const videoStoreCleared = vStore.list(weaveScopeHash()).length === 0;
      const videoPrivate = !/request_id|requestId|"req"|poll-timeout/.test(JSON.stringify(vWin.frames))
        && videoFixture.secretFree(vWin.frames);

      // Non-recoverable done card resets normally on subsequent prompt edit.
      const vTextareaAfter = vUi.root.querySelector<HTMLTextAreaElement>('textarea')!;
      vTextareaAfter.value = 'Next prompt';
      vTextareaAfter.oninput!({ isComposing: false } as InputEvent);
      await vUi.flush();
      const videoNonRecoverableResets = vWin.card('video').state === 'empty';
      vWin.close();

      // --- Flow 2: Timed-out paid 3D card survives photo replacement, prompt edit, and panel changes ---
      const gen3dSeats = join(gen3dRoot, 'seats.json');
      writeFileSync(gen3dSeats, JSON.stringify({ seats: [{ ...gen3dFixture.owner, relay: gen3dRelay.url.origin }] }));
      const photo1 = join(gen3dRoot, 'nurion-1.jpg');
      const photo2 = join(gen3dRoot, 'nurion-2.jpg');
      writeFileSync(photo1, FAKE_MESHY_JPEG);
      writeFileSync(photo2, FAKE_MESHY_JPEG);
      const gDialog = { open: photo1 };

      const gWin = openPersistCanvasWindow({
        appPath: gen3dRoot,
        userData: gen3dUserData,
        seatsPath: gen3dSeats,
        dialog: gDialog,
        appCommand: async ({ id, args }: { id: string; args: Record<string, unknown> }) => {
          if (id !== 'booth.place' || typeof args.asset !== 'string') throw new Error('Unexpected command');
          placements.push(args.asset);
          return { id: 'nurion', wall: 'back' };
        },
        thumbnail: () => 'data:image/jpeg;base64,' + FAKE_MESHY_JPEG.toString('base64'),
        now: gen3dFixture.now,
      });
      const gStore = createRecoverHandleStore({ userData: gen3dUserData, now: gen3dFixture.now });
      await gWin.send('init');
      await gWin.send('photo');
      await gWin.send('select', 'placement');
      await gWin.send('selected');
      const gen3dInitial = gWin.card('gen3d').state;
      const [gen3dHandle] = gStore.list(weaveScopeHash());
      const gen3dCost = gen3dFixture.cost();
      const gen3dLedger = JSON.stringify(gen3dFixture.ledger());

      const gUi = mountRenderer(gWin);
      // Replace photo through the real sidebar upload button.
      gDialog.open = photo2;
      gUi.root.querySelector<HTMLButtonElement>('aside button')!.click();
      await gUi.flush();
      const gen3dAfterPhoto = gWin.card('gen3d').state;

      // Type 1-char prompt edit through the real textarea.
      const gTextarea = gUi.root.querySelector<HTMLTextAreaElement>('textarea')!;
      gTextarea.value = 'Nurion 3D!';
      gTextarea.oninput!({ isComposing: false } as InputEvent);
      await gUi.flush();

      // Un-queue downstream panel by cutting [placement, panel], edit text & kind via real DOM controls (like Flow 1), then undo the cut.
      const panelCutIndex = gWin.frames.at(-1)!.model.edges.findIndex(([from, to]) => from === 'placement' && to === 'panel');
      gUi.root.querySelectorAll<HTMLButtonElement>('button.cut')[panelCutIndex]!.click();
      await gUi.flush();
      const gPanelInput = gUi.root.querySelector<HTMLInputElement>('article[data-id="panel"] input')!;
      gPanelInput.value = 'Nurion Booth';
      gPanelInput.oninput!({ isComposing: false } as InputEvent);
      await gUi.flush();
      const gPanelSelect = gUi.root.querySelector<HTMLSelectElement>('article[data-id="panel"] select')!;
      const gOpt = Array.from(gPanelSelect.querySelectorAll('option')).find(o => o.value === nextPanelKind)!;
      gOpt.selected = true;
      gPanelSelect.dispatchEvent(new gUi.window.Event('change'));
      await gUi.flush();
      const gen3dPanelTextApplied = gWin.frames.at(-1)!.model.panelText === 'Nurion Booth'
        && gWin.frames.at(-1)!.model.panelKind === nextPanelKind;
      Array.from(gUi.root.querySelectorAll<HTMLButtonElement>('header button'))
        .find(btn => btn.textContent === t('ko', 'canvas.undo'))!.click();
      await gUi.flush();

      const gen3dAfterEdits = gWin.card('gen3d').state;
      const gen3dHandleSurvived = gStore.list(weaveScopeHash())[0]?.requestId === gen3dHandle?.requestId;

      // Run All blocked by recoverFirstPaid with zero new submits.
      gUi.root.querySelector<HTMLButtonElement>('header button.primary')!.click();
      await gUi.flush();
      const gen3dRunAllBlocked = gWin.frames.at(-1)?.error === t('ko', 'canvas.recoverFirstPaid')
        && gen3dRuns === 1 && gen3dFixture.meshy.calls.creates === 1;

      // Recover via real button -> places .glb at zero extra cost.
      gen3dFixture.meshy.state.finish = 'SUCCEEDED';
      gUi.root.querySelector<HTMLButtonElement>('article[data-id="gen3d"].recoverable button')?.click();
      await gUi.flush();
      const gen3dRecovered = gWin.card('gen3d').state === 'done';
      const gen3dPlaced = placements.length === 1 && placements[0]!.endsWith('.glb')
        && readFileSync(placements[0]!).equals(FAKE_MESHY_GLB)
        && gWin.frames.at(-1)!.model.cards.some(c => c.kind === 'placement' && c.state === 'done');
      const gen3dUnchanged = gen3dCost > 0 && gen3dCost === gen3dFixture.cost()
        && gen3dLedger === JSON.stringify(gen3dFixture.ledger())
        && gen3dRuns === 1 && gen3dFixture.meshy.calls.creates === 1 && gen3dRecoverIds.length === 1;
      const gen3dStoreCleared = gStore.list(weaveScopeHash()).length === 0;
      const gen3dPrivate = !/request_id|requestId|poll-timeout/.test(JSON.stringify(gWin.frames))
        && !JSON.stringify(gWin.frames).includes(gen3dRecoverIds[0] ?? 'missing')
        && gen3dFixture.secretFree(gWin.frames);
      gWin.close();

      const evidence = {
        videoInitial, videoAfterPrompt, renderResetOnPrompt, videoHandleAfterPrompt, videoRecoverBtnAfterPrompt,
        videoRunAllBlocked, videoAfterPhoto, videoAfterPanel, videoHandleAfterAllEdits, videoStillBlocked,
        videoRecovered, videoSaved, videoUnchanged, videoStoreCleared, videoPrivate, videoNonRecoverableResets,
        gen3dInitial, gen3dAfterPhoto, gen3dPanelTextApplied, gen3dAfterEdits, gen3dHandleSurvived, gen3dRunAllBlocked,
        gen3dRecovered, gen3dPlaced, gen3dUnchanged, gen3dStoreCleared, gen3dPrivate,
      };
      ctx.recorder.event('canvas.recover.survives_prompt_edit', evidence);
      const ok = videoInitial === 'recoverable' && videoAfterPrompt === 'recoverable' && renderResetOnPrompt
        && videoHandleAfterPrompt && videoRecoverBtnAfterPrompt && videoRunAllBlocked
        && videoAfterPhoto === 'recoverable' && videoAfterPanel === 'recoverable' && videoHandleAfterAllEdits
        && videoStillBlocked && videoRecovered && videoSaved && videoUnchanged && videoStoreCleared
        && videoPrivate && videoNonRecoverableResets
        && gen3dInitial === 'recoverable' && gen3dAfterPhoto === 'recoverable' && gen3dPanelTextApplied
        && gen3dAfterEdits === 'recoverable' && gen3dHandleSurvived && gen3dRunAllBlocked
        && gen3dRecovered && gen3dPlaced && gen3dUnchanged && gen3dStoreCleared && gen3dPrivate;
      return ok
        ? { ok: true }
        : { ok: false, reason: 'recover-survives-prompt-edit', diff: JSON.stringify(evidence) };
    } finally {
      videoRelay.stop(true);
      videoFixture.close();
      gen3dRelay.stop(true);
      gen3dFixture.close();
    }
  },
}];
