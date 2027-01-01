import pack from '../../../../graphs/policies/booth-studio-adjust.yaml';

type Adjustment = 'brightness' | 'contrast' | 'saturation' | 'temperature';
type Range = { default: number; min: number; max: number; step: number };
type Linear = Range & { base: number; scale: number };
export type AdjustPolicy = { maxPx: number; adjustments: Record<Exclude<Adjustment, 'temperature'>, Linear> & { temperature: Range & { sepiaScale: number; hueScale: number } } };
const mapping = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('booth-studio-adjust.yaml: expected mapping');
  return v as Record<string, unknown>;
};
const number = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('booth-studio-adjust.yaml: expected finite number');
  return v;
};
export function parsePhotoAdjustPolicy(raw: unknown): AdjustPolicy {
  const root = mapping(raw), adjustments = mapping(root.adjustments);
  if (root.version !== 1) throw new Error('booth-studio-adjust.yaml: invalid version');
  const maxPx = number(root.max_px);
  if (!Number.isInteger(maxPx) || maxPx < 1) throw new Error('booth-studio-adjust.yaml: invalid max_px');
  const range = (v: unknown): Range => {
    const r = mapping(v);
    const result = { default: number(r.default), min: number(r.min), max: number(r.max), step: number(r.step) };
    if (result.min > result.default || result.default > result.max || result.step <= 0 || result.min >= result.max) throw new Error('booth-studio-adjust.yaml: invalid range');
    return result;
  };
  const linear = (v: unknown): Linear => {
    const r = mapping(v), result = { ...range(v), base: number(r.base), scale: number(r.scale) };
    if (Math.min(result.base + result.min * result.scale, result.base + result.max * result.scale) < 0) throw new Error('booth-studio-adjust.yaml: negative filter');
    return result;
  };
  const t = mapping(adjustments.temperature);
  const temperature = { ...range(t), sepiaScale: number(t.sepia_scale), hueScale: number(t.hue_scale) };
  if (temperature.sepiaScale < 0 || temperature.sepiaScale * Math.max(Math.abs(temperature.min), Math.abs(temperature.max)) > 100) throw new Error('booth-studio-adjust.yaml: invalid sepia scale');
  return { maxPx, adjustments: { brightness: linear(adjustments.brightness), contrast: linear(adjustments.contrast), saturation: linear(adjustments.saturation), temperature } };
}
export const photoAdjustPolicy = parsePhotoAdjustPolicy(pack);
export type Size = { readonly width: number; readonly height: number };
export type Crop = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
export type AdjustOp = { readonly type: Adjustment; readonly value: number } | { readonly type: 'crop'; readonly crop: Crop } | { readonly type: 'rotate'; readonly degrees: number } | { readonly type: 'flipH'; readonly value: boolean };
export type AdjustState = { readonly original: { readonly name: string; readonly size: Size }; readonly ops: readonly AdjustOp[]; readonly redo: readonly AdjustOp[] };
export type AdjustAction = { readonly type: 'add'; readonly op: AdjustOp } | { readonly type: 'undo' | 'redo' | 'reset' };
export function adjustReducer(state: AdjustState, action: AdjustAction): AdjustState {
  switch (action.type) {
    case 'add': return { ...state, ops: [...state.ops, action.op], redo: [] };
    case 'undo': return state.ops.length ? { ...state, ops: state.ops.slice(0, -1), redo: [...state.redo, state.ops[state.ops.length - 1]!] } : state;
    case 'redo': return state.redo.length ? { ...state, ops: [...state.ops, state.redo[state.redo.length - 1]!], redo: state.redo.slice(0, -1) } : state;
    case 'reset': return { ...state, ops: [], redo: [] };
  }
}
type Refusal = { ok: false; reason: string; notes: string[]; status: string };
const refuse = (reason: string, notes: string[] = []): Refusal => ({ ok: false, reason, notes, status: `Photo adjustment refused: ${reason}` });
const validSize = (s: Size): boolean => !!s && Number.isFinite(s.width) && Number.isFinite(s.height) && s.width > 0 && s.height > 0;
export function fitCropToPanel(imagePx: Size, panelSizeM: Size): { ok: true; crop: Crop; reason: null; notes: string[]; status: string } | Refusal {
  if (!validSize(imagePx)) return refuse('Invalid image size');
  if (!validSize(panelSizeM)) return refuse('Invalid panel size');
  const ratio = panelSizeM.width / panelSizeM.height;
  if (!Number.isFinite(ratio) || ratio <= 0) return refuse('Invalid panel ratio');
  const w = Math.min(imagePx.width, imagePx.height * panelSizeM.width / panelSizeM.height), h = Math.min(imagePx.height, imagePx.width * panelSizeM.height / panelSizeM.width);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return refuse('Invalid crop size');
  return { ok: true, crop: { x: (imagePx.width - w) / 2, y: (imagePx.height - h) / 2, w, h }, reason: null, notes: [], status: 'Panel crop ready' };
}
export type RenderPlan = { crop: Crop; rotateDeg: number; flipH: boolean; outW: number; outH: number; filter: string };
type PlanResult = { ok: true; plan: RenderPlan; reason: null; notes: string[]; status: string } | Refusal;
/** Crop coordinates refer to the original image. The last crop, rotation, flip and value of each adjustment wins. */
export function renderPlan(imagePx: Size, ops: readonly AdjustOp[], policy: AdjustPolicy = photoAdjustPolicy): PlanResult {
  if (!validSize(imagePx)) return refuse('Invalid image size');
  if (!Array.isArray(ops)) return refuse('Invalid edit list');
  let crop: Crop = { x: 0, y: 0, w: imagePx.width, h: imagePx.height }, rotateDeg = 0, flipH = false;
  const values = { brightness: policy.adjustments.brightness.default, contrast: policy.adjustments.contrast.default, saturation: policy.adjustments.saturation.default, temperature: policy.adjustments.temperature.default };
  const notes: string[] = [];
  const clampNotes = new Map<Adjustment, string>();
  for (const op of ops as readonly AdjustOp[]) {
    if (!op || typeof op !== 'object') return refuse('Invalid edit', notes);
    switch (op.type) {
      case 'crop': {
        const c = op.crop;
        if (!c || ![c.x, c.y, c.w, c.h].every(Number.isFinite) || c.x < 0 || c.y < 0 || c.w <= 0 || c.h <= 0 || c.x + c.w > imagePx.width || c.y + c.h > imagePx.height) return refuse('Invalid crop', notes);
        crop = { ...c }; break;
      }
      case 'rotate':
        if (!Number.isFinite(op.degrees) || op.degrees % 90 !== 0) return refuse('Rotation must be a multiple of 90 degrees', notes);
        rotateDeg = ((op.degrees % 360) + 360) % 360; break;
      case 'flipH': if (typeof op.value !== 'boolean') return refuse('Invalid flip', notes); flipH = op.value; break;
      case 'brightness': case 'contrast': case 'saturation': case 'temperature': {
        if (!Number.isFinite(op.value)) return refuse(`Invalid ${op.type}`, notes);
        const r = policy.adjustments[op.type];
        const value = Math.max(r.min, Math.min(r.max, op.value));
        // Only the value that wins (the last one per channel) keeps its clamp note.
        if (value !== op.value) clampNotes.set(op.type, `${op.type} ${op.value} clamped to ${value} (${r.min}–${r.max})`);
        else clampNotes.delete(op.type);
        values[op.type] = value; break;
      }
      default: return refuse('Unknown edit', notes);
    }
  }
  notes.push(...clampNotes.values());
  const scale = Math.min(1, policy.maxPx / Math.max(crop.w, crop.h));
  const width = Math.max(1, Math.round(crop.w * scale)), height = Math.max(1, Math.round(crop.h * scale));
  if (scale < 1) notes.push(`Output limited to ${policy.maxPx} px`);
  const p = policy.adjustments;
  const fmt = (v: number) => String(Math.round(v * 1000000) / 1000000);
  const filter = `brightness(${fmt(p.brightness.base + values.brightness * p.brightness.scale)}%) contrast(${fmt(p.contrast.base + values.contrast * p.contrast.scale)}%) saturate(${fmt(p.saturation.base + values.saturation * p.saturation.scale)}%) sepia(${fmt(Math.abs(values.temperature) * p.temperature.sepiaScale)}%) hue-rotate(${fmt(values.temperature * p.temperature.hueScale)}deg)`;
  return { ok: true, reason: null, notes, status: notes.length ? 'Photo adjustment ready with notes' : 'Photo adjustment ready', plan: { crop, rotateDeg, flipH, outW: rotateDeg % 180 ? height : width, outH: rotateDeg % 180 ? width : height, filter } };
}
export interface Canvas2D<Image> { filter: string; save(): void; restore(): void; translate(x: number, y: number): void; rotate(angle: number): void; scale(x: number, y: number): void; drawImage(image: Image, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void }
export function applyRenderPlan<Image>(ctx: Canvas2D<Image>, image: Image, plan: RenderPlan): void {
  ctx.save();
  try {
    ctx.filter = plan.filter;
    ctx.translate(plan.outW / 2, plan.outH / 2);
    ctx.rotate(plan.rotateDeg * Math.PI / 180);
    ctx.scale(plan.flipH ? -1 : 1, 1);
    const w = plan.rotateDeg % 180 ? plan.outH : plan.outW, h = plan.rotateDeg % 180 ? plan.outW : plan.outH;
    ctx.drawImage(image, plan.crop.x, plan.crop.y, plan.crop.w, plan.crop.h, -w / 2, -h / 2, w, h);
  } finally { ctx.restore(); }
}
export function editedFileName(name: string): string { return `${name.replace(/\.[^./\\]+$/u, '')}-edited.png`; }
export type PhotoAdjustEvent = { type: 'booth.photo-adjust.requested'; imagePx: Size; panelSizeM: Size; ops: readonly AdjustOp[] };
export function handlePhotoAdjustEvent(event: PhotoAdjustEvent): PlanResult {
  if (!event || event.type !== 'booth.photo-adjust.requested') return refuse('Invalid event');
  const fit = fitCropToPanel(event.imagePx, event.panelSizeM);
  if (!fit.ok) return fit;
  if (!Array.isArray(event.ops)) return refuse('Invalid edit list');
  return renderPlan(event.imagePx, [{ type: 'crop', crop: fit.crop }, ...event.ops]);
}
