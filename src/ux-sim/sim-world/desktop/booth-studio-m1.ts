// BOOTH-STUDIO-M1 (대표 12-06 17:4x «Booth Studio 를 엘라누스 데스크톱으로 · 제작 바로 시작») — sim scene over the REAL studio
// rules (apps/desktop/src/booth-studio/booth-model.ts) and the REAL window opener with a fake Electron window.
// Done-when: Elanous → Booth Studio opens ONE sandboxed window on the local page; a second open focuses it.
// Done-when: the default booth is 3 × 3 m with 2.5 m walls — back wall 2.9 × 2.5 m picture surface, open front.
// Done-when: a photo goes on the back wall, is swapped for another, and the name board takes a logo — each a status line.
// Done-when: a resize to 6 × 3 m keeps the pictures and stretches the back wall; out-of-range sizes are clamped with a line.
// Done-when: a GIF / empty / oversize file is refused with a line and the booth is unchanged (failure path).
// Done-when: the export name is booth-<w>x<d>m-<stamp>.png at 1920 × 1080.
// Done-when: «Export views» makes corner · front · top PNGs and the window saves them into Downloads/Booth Studio (no dialog).
import { join, relative } from 'node:path';
import { BoothStudioOpener, type BoothStudioDownloadLike, type BoothStudioWindowLike } from '../../../../apps/desktop/src/booth-studio/booth-studio-window.js';
import {
  boothScene, boothStudioPolicy, checkImageFile, exportFileName, exportViewsPlan, initialStudioState, studioReducer, type StudioState,
} from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOOTH-STUDIO-M1',
  title: 'Booth Studio opens in the desktop: real-size 3 × 3 m booth, photo on the back wall, swap, resize, PNG export name',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = boothStudioPolicy();

    // 1 · the window: one at a time, sandboxed, local page.
    const windows: Array<{ sandbox: boolean; partition: string; loaded: string[]; focused: number }> = [];
    const downloadListeners: Array<(event: unknown, item: BoothStudioDownloadLike) => void> = [];
    const madeFolders: string[] = [];
    const opener = new BoothStudioOpener({
      downloadsDir: join(ctx.universeRoot, 'Downloads'),
      fs: { exists: () => false, mkdirp: (p) => { madeFolders.push(p); } },
      htmlPath: '/Applications/Elanous.app/Contents/Resources/app.asar/src/booth-studio/booth-studio.html',
      createWindow: (o) => {
        const w = { sandbox: o.webPreferences.sandbox, partition: o.webPreferences.partition, loaded: [] as string[], focused: 0 };
        windows.push(w);
        const win: BoothStudioWindowLike = {
          webContents: { setWindowOpenHandler: () => undefined, on: () => undefined, session: { on: (_e, l) => { downloadListeners.push(l); } } },
          loadFile: async (p) => { w.loaded.push(p); },
          isDestroyed: () => false, isMinimized: () => false, restore: () => undefined,
          focus: () => { w.focused++; }, on: () => undefined,
        };
        return win;
      },
    });
    check('menu → Booth Studio opens one sandboxed window, then focuses it', [opener.open().outcome, opener.open().outcome, windows.length, windows[0]?.sandbox, windows[0]?.partition, windows[0]?.focused, windows[0]?.loaded[0]?.endsWith('src/booth-studio/booth-studio.html')], ['opened', 'focused', 1, true, 'booth-studio', 1, true]);

    // 2 · the default booth in real metres.
    let s: StudioState = initialStudioState(policy);
    const scene0 = boothScene(s.dims, policy);
    const back0 = scene0.panels.find((p) => p.id === 'back')!;
    check('default booth 3 × 3 m · wall 2.5 m · back wall picture 2.9 × 2.5 m', [s.dims, back0.size.map((n) => Math.round(n * 100) / 100)], [{ widthM: 3, depthM: 3, heightM: 2.5 }, [2.9, 2.5]]);
    check('five surfaces take pictures', scene0.panels.map((p) => p.label), ['Back wall', 'Left wall', 'Right wall', 'Name board', 'Counter front']);

    // 3 · photo → back wall · swap · logo → name board.
    const photo = { id: 'a1', name: 'booth-photo.jpg', widthPx: 1600, heightPx: 1200 };
    const photo2 = { id: 'a2', name: 'booth-photo-v2.jpg', widthPx: 1600, heightPx: 1200 };
    const logo = { id: 'a3', name: 'kd-logo.png', widthPx: 1200, heightPx: 200 };
    for (const a of [photo, photo2, logo]) s = studioReducer(s, { type: 'add-asset', asset: a }, policy);
    s = studioReducer(s, { type: 'assign', panelId: 'back', assetId: 'a1' }, policy);
    check('photo on the back wall', [s.panels.back?.assetId, s.status.text], ['a1', 'Back wall ← booth-photo.jpg']);
    s = studioReducer(s, { type: 'assign', panelId: 'back', assetId: 'a2' }, policy);
    check('swap the back wall picture', [s.panels.back?.assetId, s.status.text], ['a2', 'Back wall ← booth-photo-v2.jpg']);
    s = studioReducer(s, { type: 'assign', panelId: 'fascia', assetId: 'a3' }, policy);
    check('logo on the name board', [s.panels.fascia?.assetId, s.selectedPanel], ['a3', 'fascia']);

    // 4 · resize keeps pictures · clamps.
    s = studioReducer(s, { type: 'set-dims', input: { widthM: 6, depthM: 3, heightM: 2.5 } }, policy);
    const back6 = boothScene(s.dims, policy).panels.find((p) => p.id === 'back')!;
    check('6 × 3 m keeps the pictures and stretches the back wall', [s.panels.back?.assetId, s.panels.fascia?.assetId, Math.round(back6.size[0] * 100) / 100], ['a2', 'a3', 5.9]);
    const before = s;
    s = studioReducer(s, { type: 'set-dims', input: { widthM: 30, depthM: 3, heightM: 2.5 } }, policy);
    check('30 m is clamped to 12 m with a line', [s.dims.widthM, s.status.text], [12, 'Width 30 m is outside 1–12 m — set to 12 m']);
    s = before;

    // 5 · failure path: unusable files are refused, the booth is unchanged.
    const refusals = [
      checkImageFile({ name: 'anim.gif', type: 'image/gif', size: 2000 }, policy),
      checkImageFile({ name: 'empty.png', type: 'image/png', size: 0 }, policy),
      checkImageFile({ name: 'huge.jpg', type: 'image/jpeg', size: 90_000_000 }, policy),
    ].map((r) => (r.ok ? 'ok' : r.message));
    check('GIF / empty / oversize refused with a line each', refusals, ['anim.gif: only PNG, JPEG or WebP pictures can go on a panel', 'empty.png: the file is empty', 'huge.jpg: 90 MB is over the 25 MB limit']);
    const afterBad = studioReducer(s, { type: 'error', text: refusals[0]! }, policy);
    check('a refusal changes nothing but the status line', [afterBad.panels === s.panels, afterBad.assets === s.assets, afterBad.status.level], [true, true, 'error']);

    // 6 · export.
    check('PNG export name and size', [exportFileName(s.dims, new Date(2026, 11, 9, 10, 30), policy), policy.export.widthPx, policy.export.heightPx], ['booth-6x3m-20261209-1030.png', 1920, 1080]);

    // 7 · export views → saved straight into Downloads/Booth Studio by the REAL window (no save dialog per picture).
    const plan = exportViewsPlan(s.dims, new Date(2026, 11, 9, 10, 30), policy);
    const savedTo: string[] = [];
    for (const step of plan) {
      for (const l of downloadListeners) l({}, { getFilename: () => step.fileName, setSavePath: (p) => { savedTo.push(relative(ctx.universeRoot, p).replaceAll('\\', '/')); }, once: () => undefined });
    }
    check('export views: corner · front · top saved into Downloads/Booth Studio', [plan.map((x) => x.view), savedTo, madeFolders.length > 0], [
      ['corner', 'front', 'top'],
      ['Downloads/Booth Studio/booth-6x3m-20261209-1030-corner.png', 'Downloads/Booth Studio/booth-6x3m-20261209-1030-front.png', 'Downloads/Booth Studio/booth-6x3m-20261209-1030-top.png'],
      true,
    ]);

    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\n') };
  },
}];
