import {
  applyRender, editedName, handlePhotoRenderEvent, historyReducer, planRender, renderHistory,
  type PhotoCanvas2D, type PhotoStep,
} from '../../../../apps/desktop/src/booth-studio/photo-render.js';
import type { SimWorldScenario } from '../types.js';

const white = [250, 249, 248, 255];
const red = [80, 20, 10, 255];
type Sample = { pixel: number[]; corners: number[][] };
const photo: Sample = { pixel: white, corners: [white, white, white, white] };
const logo: Sample = { pixel: red, corners: [] };
const original = { name: '01-reception-counter.jpg', size: { width: 1024, height: 1024 } };
export const lessonSteps: PhotoStep[] = [
  { id: 'layer.removeBackground' },
  { id: 'image.canvasSize', params: { width: 1080, height: 1080, anchor: 'center', extensionColor: 'white' } },
  { id: 'file.placeEmbedded', params: { path: 'asset:logo', scale: 20, center: [972, 972] } },
];
export const logoSize = { logo: { width: 200, height: 100 } };

// The canvas boundary tracks one composited sample, four corner samples and the actual drawing calls.
export function sampleCanvas() {
  const calls: unknown[][] = [];
  const createSurface = (width: number, height: number) => {
    const image: Sample = { pixel: [0, 0, 0, 0], corners: [] };
    let drawings = 0;
    let background: number[] | undefined;
    const ctx: PhotoCanvas2D<Sample> = {
      filter: 'none', fillStyle: '', font: '', textAlign: 'left',
      save() {}, restore() {},
      translate(x, y) { calls.push(['translate', x, y]); },
      rotate(angle) { calls.push(['rotate', angle]); },
      scale(x, y) { calls.push(['scale', x, y]); },
      drawImage(source, ...rect) {
        calls.push(['drawImage', source === logo ? 'logo' : 'photo', ...rect, this.filter]);
        if (drawings++ === 0) {
          image.pixel = [...(source.pixel[3] || !background ? source.pixel : background)];
          image.corners = source.corners;
        }
      },
      fillRect(...rect) {
        calls.push(['fillRect', this.fillStyle, ...rect]);
        if (this.fillStyle === '#ffffff') background = [255, 255, 255, 255];
      },
      fillText(...args) { calls.push(['fillText', this.font, this.fillStyle, this.textAlign, ...args]); },
      measureText(text) { return { width: [...text].length * 10 }; },
      getImageData(x, y, w, h) {
        const index = (x ? 1 : 0) + (y ? 2 : 0);
        const values = w === 1 && h === 1 ? (image.corners[index] ?? image.pixel) : [...image.pixel, ...red];
        return { data: new Uint8ClampedArray(values) };
      },
      putImageData(pixels) {
        calls.push(['putImageData', [...pixels.data]]);
        image.pixel = [...pixels.data.slice(0, 4)];
      },
    };
    calls.push(['surface', width, height]);
    return { ctx, image };
  };
  return { createSurface, calls, photo, logo };
}

type Check = (name: string, actual: unknown, expected: unknown) => void;
const scenes: Array<{ id: string; title: string; check: (check: Check) => void | Promise<void> }> = [
  { id: 'BOOTH-PHOTO-RENDER', title: 'Solid background, square canvas and logo', async check(check) {
    const canvas = sampleCanvas();
    const output = canvas.createSurface(1080, 1080);
    const plan = planRender(original.size, lessonSteps, logoSize);
    const report = await applyRender(output.ctx, { ...canvas, original: canvas.photo, assets: { logo: canvas.logo } }, plan);
    check('report', [report.ok, report.outW, report.outH, report.skipped], [true, 1080, 1080, []]);
    check('output sample', output.image.pixel, [255, 255, 255, 255]);
    check('paint', canvas.calls.filter(call => call[0] === 'fillRect' || call[1] === 'logo'), [
      ['fillRect', '#ffffff', 0, 0, 1080, 1080],
      ['drawImage', 'logo', 0, 0, 200, 100, 952, 962, 40, 20, 'none'],
    ]);
    check('original sample', canvas.photo.pixel, [250, 249, 248, 255]);
    check('name', editedName(original.name), '01-reception-counter-edited.png');
  } },
  { id: 'BOOTH-PHOTO-RENDER-SKIP', title: 'Engine skips, missing logo and bounds', async check(check) {
    const canvas = sampleCanvas();
    const source = { ...canvas.photo, corners: [white, red, white, white] };
    const output = canvas.createSurface(2048, 1935);
    const plan = planRender({ width: 100, height: 80 }, [
      { id: 'layer.removeBackground' }, { id: 'select.subject' },
      lessonSteps[2]!,
      { id: 'image.rotation.arbitrary', params: { angle: 30, direction: 'cw' } },
      { id: 'image.imageSize', params: { width: 4096 } },
    ]);
    const report = await applyRender(output.ctx, { ...canvas, original: source }, plan);
    check('skips', report.skipped, [
      { index: 0, id: 'layer.removeBackground', reason: 'background is not a solid color — needs the PhotoCraft engine — skipped, the rest applied' },
      { index: 1, id: 'select.subject', reason: 'needs the PhotoCraft engine — skipped, the rest applied' },
      { index: 2, id: 'file.placeEmbedded', reason: 'Missing embedded image asset' },
    ]);
    check('size', [report.ok, report.outW, report.outH, report.notes], [true, 2048, 1935, ['Output limited to 2048 px']]);
    check('rotation', canvas.calls.filter(call => call[0] === 'surface').slice(1), [
      ['surface', 100, 80], ['surface', 127, 120], ['surface', 2048, 1935],
    ]);
  } },
  { id: 'BOOTH-PHOTO-RENDER-HISTORY', title: 'Undo, redo, branch and reset', check(check) {
    const initial = renderHistory(original);
    const [a, b, c] = lessonSteps as [PhotoStep, PhotoStep, PhotoStep];
    const full = [a, b, c].reduce((state, step) => historyReducer(state, { type: 'add', step }), initial);
    const undo = historyReducer(historyReducer(full, { type: 'undo' }), { type: 'undo' });
    const redo = historyReducer(undo, { type: 'redo' });
    const branch = historyReducer(redo, { type: 'add', step: a });
    const reset = historyReducer(branch, { type: 'reset' });
    check('stages', [undo, redo, branch, reset].map(s => [s.steps.map(step => step.id), s.redo.map(step => step.id)]), [
      [['layer.removeBackground'], ['file.placeEmbedded', 'image.canvasSize']],
      [['layer.removeBackground', 'image.canvasSize'], ['file.placeEmbedded']],
      [['layer.removeBackground', 'image.canvasSize', 'layer.removeBackground'], []], [[], []],
    ]);
    check('original', [initial, full, undo, redo, branch, reset].map(s => s.original),
      Array(6).fill({ name: '01-reception-counter.jpg', size: { width: 1024, height: 1024 } }));
  } },
  { id: 'BOOTH-PHOTO-RENDER-EVENT', title: 'Synthetic request reaches the event handler', check(check) {
    const plan = handlePhotoRenderEvent({
      type: 'booth.photo-render.requested', imagePx: original.size, assets: logoSize,
      steps: [...lessonSteps, { id: 'select.subject' }, { id: 'unknown' }],
    });
    check('plan', [plan.ok, plan.outW, plan.outH, plan.ops.map(op => op.kind), plan.skipped, plan.status], [
      true, 1080, 1080, ['background', 'copy', 'place', 'engine'], [
        { index: 3, id: 'select.subject', reason: 'needs the PhotoCraft engine — skipped, the rest applied' },
        { index: 4, id: 'unknown', reason: 'Unsupported PhotoCraft command' },
      ], 'Photo render ready with notes',
    ]);
  } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id, title: scene.title, async run(ctx) {
    const failures: string[] = [];
    await scene.check((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
