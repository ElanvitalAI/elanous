import { adjustReducer, applyRenderPlan, editedFileName, fitCropToPanel, handlePhotoAdjustEvent, renderPlan, type AdjustOp, type AdjustState } from '../../../../apps/desktop/src/booth-studio/photo-adjust.js';
import type { SimWorldScenario } from '../types.js';

const image = { width: 4000, height: 3000 }, panel = { width: 2.9, height: 2.5 };
const crop = { x: 260, y: 0, w: 3480, h: 3000 };
const edits: AdjustOp[] = [{ type: 'brightness', value: 20 }, { type: 'contrast', value: 10 }, { type: 'saturation', value: -15 }, { type: 'temperature', value: 50 }, { type: 'rotate', degrees: 90 }];
type Check = (name: string, actual: unknown, expected: unknown) => void;
const scenes: Array<{ id: string; title: string; check: (check: Check) => void }> = [
  { id: 'BOOTH-PHOTO-ADJUST-PLAN', title: 'Panel crop, color and canvas plan', check(check) {
    const fit = fitCropToPanel(image, panel);
    check('crop', fit.ok && fit.crop, crop);
    const r = renderPlan(image, [{ type: 'crop', crop }, ...edits]);
    if (!r.ok) { check('plan accepted', r.reason, null); return; }
    check('plan', r.plan, { crop, rotateDeg: 90, flipH: false, outW: 1766, outH: 2048, filter: 'brightness(120%) contrast(110%) saturate(85%) sepia(20%) hue-rotate(-15deg)' });
    const calls: unknown[] = [];
    const ctx = { filter: '', save: () => calls.push(['save']), restore: () => calls.push(['restore']), translate: (x: number, y: number) => calls.push(['translate', x, y]), rotate: (x: number) => calls.push(['rotate', x]), scale: (x: number, y: number) => calls.push(['scale', x, y]), drawImage: (...args: unknown[]) => calls.push(['drawImage', ...args]) };
    applyRenderPlan(ctx, 'image', r.plan);
    check('canvas', [ctx.filter, calls], ['brightness(120%) contrast(110%) saturate(85%) sepia(20%) hue-rotate(-15deg)', [['save'], ['translate', 883, 1024], ['rotate', Math.PI / 2], ['scale', 1, 1], ['drawImage', 'image', 260, 0, 3480, 3000, -1024, -883, 2048, 1766], ['restore']]]);
    check('name', editedFileName('photo.jpg'), 'photo-edited.png');
  } },
  { id: 'BOOTH-PHOTO-ADJUST-UNDO', title: 'Undo, redo and original preservation', check(check) {
    const [a, b, c] = edits as [AdjustOp, AdjustOp, AdjustOp, ...AdjustOp[]];
    const original = { name: 'photo.jpg', size: image };
    const initial: AdjustState = { original, ops: [], redo: [] };
    const full = [a, b, c].reduce((s, op) => adjustReducer(s, { type: 'add', op }), initial);
    const once = adjustReducer(full, { type: 'undo' }), twice = adjustReducer(once, { type: 'undo' }), again = adjustReducer(twice, { type: 'redo' }), branch = adjustReducer(again, { type: 'add', op: a }), reset = adjustReducer(branch, { type: 'reset' });
    check('history', [once.ops, twice.ops, twice.redo, again.ops, again.redo, branch.redo, reset.ops, reset.redo], [[{ type: 'brightness', value: 20 }, { type: 'contrast', value: 10 }], [{ type: 'brightness', value: 20 }], [{ type: 'saturation', value: -15 }, { type: 'contrast', value: 10 }], [{ type: 'brightness', value: 20 }, { type: 'contrast', value: 10 }], [{ type: 'saturation', value: -15 }], [], [], []]);
    check('original', [initial, full, once, twice, again, branch, reset].map(s => s.original), Array(7).fill({ name: 'photo.jpg', size: { width: 4000, height: 3000 } }));
  } },
  { id: 'BOOTH-PHOTO-ADJUST-REFUSE', title: 'Clamp and refusal', check(check) {
    const r = renderPlan(image, [{ type: 'brightness', value: 200 }]);
    check('clamp', [r.ok, r.notes, r.ok && r.plan.filter], [true, ['brightness 200 clamped to 100 (-100–100)', 'Output limited to 2048 px'], 'brightness(200%) contrast(100%) saturate(100%) sepia(0%) hue-rotate(0deg)']);
    check('refuse', renderPlan({ width: 0, height: 0 }, []), { ok: false, reason: 'Invalid image size', notes: [], status: 'Photo adjustment refused: Invalid image size' });
  } },
  { id: 'BOOTH-PHOTO-ADJUST-EVENT', title: 'Synthetic request through the real event entry', check(check) {
    const r = handlePhotoAdjustEvent({ type: 'booth.photo-adjust.requested', imagePx: image, panelSizeM: panel, ops: edits });
    check('event', r, { ok: true, reason: null, notes: ['Output limited to 2048 px'], status: 'Photo adjustment ready with notes', plan: { crop, rotateDeg: 90, flipH: false, outW: 1766, outH: 2048, filter: 'brightness(120%) contrast(110%) saturate(85%) sepia(20%) hue-rotate(-15deg)' } });
  } },
];
export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({ id: scene.id, title: scene.title, async run(ctx) {
  const failures: string[] = [];
  scene.check((name, actual, expected) => {
    ctx.recorder.event('desktop.check', { name, actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  });
  return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
} }));
