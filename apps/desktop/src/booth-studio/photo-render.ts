import pack from '../../../../graphs/policies/booth-studio-photo-render.yaml';
import type { Canvas2D as AdjustCanvas, Size } from './photo-adjust.js';

type Format = 'png' | 'jpeg' | 'webp';
type Align = 'left' | 'center' | 'right';
type Point = readonly [number, number];
type Rect = readonly [number, number, number, number];
export type PhotoStep = { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
export type PhotoAssets = Readonly<Record<string, Size>>;
type Locale = 'en' | 'ko';
const colors: ReadonlyMap<string, string> = new Map([
  ['white', '#ffffff'], ['black', '#000000'], ['gray', '#808080'], ['transparent', 'transparent'],
]);
const color = (value: unknown) => typeof value === 'string'
  ? colors.get(value) ?? (/^#[0-9a-f]{6}$/iu.test(value) ? value : undefined)
  : undefined;

const filterKeys = ['brightness', 'contrast', 'saturation', 'hue', 'lightness', 'temperature_sepia',
  'temperature_hue', 'warming_hue', 'cooling_hue', 'density', 'exposure', 'blur'] as const;
const statusKeys = ['ready', 'notes', 'refused'] as const;
const invalidPolicy = (): never => { throw new Error('booth-studio-photo-render.yaml: invalid render policy'); };
function mapping(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidPolicy();
  return value as Record<string, unknown>;
}
function policyNumber(value: unknown, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return invalidPolicy();
  return value;
}
function idSet(value: unknown): ReadonlySet<string> {
  if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== 'string' || !id.trim())) return invalidPolicy();
  const result = new Set<string>(value);
  return result.size === value.length ? result : invalidPolicy();
}
export function parsePhotoRenderPolicy(raw: unknown) {
  const root = mapping(raw);
  if (root.version !== 1) return invalidPolicy();
  const render = mapping(root.render);
  const local = idSet(render.local), engine = idSet(render.engine);
  if ([...local].some(id => engine.has(id))) return invalidPolicy();
  const maxPx = policyNumber(render.max_px, 1);
  const tolerance = policyNumber(render.tolerance, 0, 255);
  const extensionColor = color(render.extension_color) ?? invalidPolicy();
  const fontMinPx = policyNumber(render.font_min_px, 1);
  const fontMaxPx = policyNumber(render.font_max_px, fontMinPx);
  if (!Number.isSafeInteger(maxPx)) return invalidPolicy();
  const lineHeight = policyNumber(render.line_height, 1);
  const mappingValues = mapping(render.filter);
  const filters = Object.fromEntries(filterKeys.map(key => [
    key, policyNumber(mappingValues[key], key.endsWith('hue') ? -Infinity : 0),
  ])) as Record<typeof filterKeys[number], number>;
  const messages = mapping(render.status);
  const status = Object.fromEntries(statusKeys.map(key => {
    const { en, ko } = mapping(messages[key]);
    if (typeof en !== 'string' || !en.trim() || typeof ko !== 'string' || !ko.trim()) return invalidPolicy();
    return [key, { en, ko }];
  })) as Record<typeof statusKeys[number], Record<Locale, string>>;
  return { local, engine, maxPx, tolerance, extensionColor, fontMinPx, fontMaxPx, lineHeight, filters, status };
}
export type PhotoRenderPolicy = ReturnType<typeof parsePhotoRenderPolicy>;
export const photoRenderPolicy = parsePhotoRenderPolicy(pack);
export function classifyStep(step: PhotoStep, policy = photoRenderPolicy): 'local' | 'engine' | 'unsupported' {
  if (policy.local.has(step.id)) return 'local';
  return policy.engine.has(step.id) ? 'engine' : 'unsupported';
}

type ExportInfo = { format: Format; quality?: number };
type StepRef = { index: number; step: PhotoStep };
type Operation =
  | { kind: 'copy'; src: Rect; dest: Rect; background?: string; radians?: number; outputScale?: Point; flip?: Point; filter?: string }
  | { kind: 'text'; ref: StepRef; scale: Point; text: string; x: number; y: number; box?: number; size: number; color: string; align: Align; lineHeight: number }
  | { kind: 'place'; ref: StepRef; asset: string; dest: Rect; size: Size }
  | { kind: 'background'; ref: StepRef; tolerance: number }
  | { kind: 'engine'; refs: StepRef[] };
type RenderOp = Operation & Size;
type Skipped = { index: number; id: string; reason: string };
type RenderReport = { ok: boolean; reason: string | null; status: string; notes: string[]; skipped: Skipped[]; outW: number; outH: number; export?: ExportInfo };
export type PhotoRenderPlan = RenderReport & { ops: RenderOp[]; input: Size; policy: PhotoRenderPolicy; locale: Locale };
const engineReason = 'needs the PhotoCraft engine — skipped, the rest applied';
const appearsMulticolor = 'background is not a solid color';
const skip = ({ index, step }: StepRef, reason: string): Skipped => ({ index, id: step.id, reason });
const validSize = (size: Size | undefined): size is Size => !!size && Number.isSafeInteger(size.width) &&
  Number.isSafeInteger(size.height) && size.width > 0 && size.height > 0;
const full = ({ width, height }: Size): Rect => [0, 0, width, height];
const num = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const percent = (value: number) => Math.max(0, Math.min(100, value));
const formatNumber = (value: number) => Number(value.toFixed(6));
function statusFor(report: RenderReport, policy: PhotoRenderPolicy, locale: Locale): string {
  if (!report.ok) return `${policy.status.refused[locale]}: ${report.reason}`;
  return policy.status[report.notes.length || report.skipped.length ? 'notes' : 'ready'][locale];
}

function colorFilter(id: string, p: NonNullable<PhotoStep['params']>, f: PhotoRenderPolicy['filters'], pixelScale: number): string | undefined {
  const linear = (value: number) => formatNumber(Math.max(0, 100 + value));
  const hue = (value: number) => `hue-rotate(${formatNumber(value)}deg)`;
  const sepia = (value: number) => `sepia(${formatNumber(percent(value))}%)`;
  const saturation = `saturate(${linear(num(p.saturation, 0) * f.saturation)}%)`;
  switch (id) {
    case 'image.adjustments.brightnessContrast':
      return `brightness(${linear(num(p.brightness, 0) * f.brightness)}%) contrast(${linear(num(p.contrast, 0) * f.contrast)}%)`;
    case 'image.adjustments.hueSaturation': {
      const parts = [saturation];
      if (p.hue) parts.unshift(hue(num(p.hue, 0) * f.hue));
      if (p.lightness) parts.push(`brightness(${linear(num(p.lightness, 0) * f.lightness)}%)`);
      return parts.join(' ');
    }
    case 'image.adjustments.vibrance': {
      const temperature = num(p.temperature, 0);
      return `${saturation} ${sepia(Math.abs(temperature) * f.temperature_sepia)} ${hue(temperature * f.temperature_hue)}`;
    }
    case 'image.adjustments.exposure': return `brightness(${formatNumber(2 ** (num(p.exposure, 0) * f.exposure) * 100)}%)`;
    case 'image.adjustments.desaturate':
    case 'image.adjustments.blackWhite': return 'grayscale(100%)';
    case 'image.adjustments.invert': return 'invert(100%)';
    case 'image.adjustments.photoFilter': {
      const density = percent(num(p.density, 0) * f.density);
      if (p.filter === 'sepia') return sepia(density);
      if (typeof p.filter === 'string' && p.filter.startsWith('warming')) return `${sepia(density)} ${hue(density * f.warming_hue)}`;
      if (typeof p.filter === 'string' && p.filter.startsWith('cooling')) return `${sepia(density)} ${hue(density * f.cooling_hue)}`;
      return undefined;
    }
    case 'filter.blur.gaussianBlur': return `blur(${formatNumber(Math.max(0, num(p.radius, 0) * f.blur * pixelScale))}px)`;
  }
}

const anchors: ReadonlyMap<unknown, Point> = new Map([
  ['topLeft', [0, 0]], ['topCenter', [0.5, 0]], ['top', [0.5, 0]], ['topRight', [1, 0]],
  ['left', [0, 0.5]], ['middleLeft', [0, 0.5]], ['center', [0.5, 0.5]], ['right', [1, 0.5]],
  ['middleRight', [1, 0.5]], ['bottomLeft', [0, 1]], ['bottom', [0.5, 1]], ['bottomCenter', [0.5, 1]], ['bottomRight', [1, 1]],
]);
const rotations: ReadonlyMap<string, number> = new Map([
  ['image.imageRotation.90cw', 90], ['image.imageRotation.90ccw', -90], ['image.imageRotation.180', 180],
]);
function rotated(size: Size, degrees: number, background?: string): Extract<Operation, { kind: 'copy' }> & Size {
  const radians = degrees * Math.PI / 180;
  const rightAngle = degrees % 90 === 0;
  const swapped = degrees % 180 !== 0;
  const width = rightAngle ? (swapped ? size.height : size.width)
    : Math.ceil(Math.abs(size.width * Math.cos(radians)) + Math.abs(size.height * Math.sin(radians)));
  const height = rightAngle ? (swapped ? size.width : size.height)
    : Math.ceil(Math.abs(size.width * Math.sin(radians)) + Math.abs(size.height * Math.cos(radians)));
  return { kind: 'copy', width, height, src: full(size), dest: [-size.width / 2, -size.height / 2, size.width, size.height], radians, background };
}

export function planRender(imagePx: Size, steps: readonly PhotoStep[], assets: PhotoAssets = {}, policy = photoRenderPolicy, locale: Locale = 'en'): PhotoRenderPlan {
  const plan: PhotoRenderPlan = { ok: true, reason: null, status: '', input: imagePx, ops: [], outW: 0, outH: 0, notes: [], skipped: [], policy, locale };
  if (!validSize(imagePx) || !Array.isArray(steps)) {
    plan.ok = false;
    plan.reason = validSize(imagePx) ? 'Invalid edit list' : 'Invalid image size';
    plan.status = statusFor(plan, policy, locale);
    return plan;
  }
  // Command coordinates refer to the logical image. Surface dimensions track its bounded raster.
  let size = { ...imagePx };
  const limit = (requested: Size, label = 'Output'): Size => {
    const factor = Math.min(1, policy.maxPx / Math.max(requested.width, requested.height));
    if (factor < 1) plan.notes.push(`${label} limited to ${policy.maxPx} px`);
    return { width: Math.max(1, Math.round(requested.width * factor)), height: Math.max(1, Math.round(requested.height * factor)) };
  };
  const scaleFor = (logical: Size, pixels: Size): Point =>
    [pixels.width / logical.width, pixels.height / logical.height];
  const scaleRect = ([x, y, width, height]: Rect, [sx, sy]: Point): Rect =>
    [x * sx, y * sy, width * sx, height * sy];
  let raster = limit(size, 'Input');
  if (raster.width !== size.width || raster.height !== size.height) {
    plan.ops.push({ kind: 'copy', ...raster, src: full(size), dest: full(raster) });
  }
  const appendCopy = (op: Extract<Operation, { kind: 'copy' }> & Size, rasterOut: Size) => {
    const outputScale = scaleFor(op, rasterOut);
    plan.ops.push({
      ...op, ...rasterOut,
      src: scaleRect(op.src, scaleFor(size, raster)),
      ...(op.radians === undefined
        ? { dest: scaleRect(op.dest, outputScale) }
        : { outputScale }),
    });
    size = { width: op.width, height: op.height };
    raster = rasterOut;
  };
  for (const [index, step] of (steps as readonly PhotoStep[]).entries()) {
    const ref = { index, step };
    const p = step.params ?? {};
    const classification = classifyStep(step, policy);
    const omit = (reason: string) => plan.skipped.push(skip(ref, reason));
    if (classification === 'unsupported') { omit('Unsupported PhotoCraft command'); continue; }
    if (classification === 'engine') {
      omit(engineReason);
      const previous = plan.ops.at(-1);
      if (previous?.kind === 'engine') previous.refs.push(ref);
      else plan.ops.push({ kind: 'engine', ...raster, refs: [ref] });
      continue;
    }
    const degrees = rotations.get(step.id);
    if (degrees !== undefined) {
      const output = degrees % 180 === 0 ? raster : { width: raster.height, height: raster.width };
      appendCopy(rotated(size, degrees), output);
      continue;
    }
    const filter = colorFilter(step.id, p, policy.filters, Math.max(raster.width, raster.height) / Math.max(size.width, size.height));
    if (filter) { appendCopy({ kind: 'copy', ...size, src: full(size), dest: full(size), filter }, raster); continue; }

    switch (step.id) {
      case 'image.crop': {
        const x = num(p.x, 0), y = num(p.y, 0);
        const width = num(p.width, 0), height = num(p.height, 0);
        if (!validSize({ width, height }) || x < 0 || y < 0 || x + width > size.width || y + height > size.height) {
          omit('Crop is outside the current image');
          break;
        }
        appendCopy({ kind: 'copy', width, height, src: [x, y, width, height], dest: [0, 0, width, height] }, limit({ width, height }, 'Crop'));
        break;
      }
      case 'image.rotation.arbitrary': {
        const rotation = rotated(size, num(p.angle, 0) * (p.direction === 'ccw' || p.direction === 'counterclockwise' ? -1 : 1), policy.extensionColor);
        appendCopy(rotation, limit(rotation, 'Rotation'));
        break;
      }
      case 'image.imageRotation.flipCanvasHorizontal':
      case 'image.imageRotation.flipCanvasVertical': {
        const horizontal = step.id.endsWith('Horizontal');
        appendCopy({ kind: 'copy', ...size, src: full(size), dest: [horizontal ? -size.width : 0, horizontal ? 0 : -size.height, size.width, size.height], flip: horizontal ? [-1, 1] : [1, -1] }, raster);
        break;
      }
      case 'image.imageSize': {
        const scale = num(p.percent, 100) / 100;
        const width = num(p.width, 0), height = num(p.height, 0);
        const dest = limit({
          width: width || (height ? height * size.width / size.height : size.width * scale),
          height: height || (width ? width * size.height / size.width : size.height * scale),
        });
        appendCopy({ kind: 'copy', ...dest, src: full(size), dest: full(dest) }, dest);
        break;
      }
      case 'image.canvasSize': {
        const width = num(p.width, size.width), height = num(p.height, size.height);
        if (!validSize({ width, height })) { omit('Invalid canvas size'); break; }
        const [ax, ay] = anchors.get(p.anchor ?? 'center') ?? [0.5, 0.5];
        const dest: Rect = [Math.round((width - size.width) * ax), Math.round((height - size.height) * ay), size.width, size.height];
        appendCopy({ kind: 'copy', width, height, src: full(size), dest, background: color(p.extensionColor) ?? policy.extensionColor }, limit({ width, height }, 'Canvas'));
        break;
      }
      case 'type.create': {
        const bounds = p.box && typeof p.box === 'object' ? p.box as { width?: unknown } : undefined;
        const box = num(bounds?.width ?? p.box, 0);
        const fontSize = Math.max(policy.fontMinPx, Math.min(policy.fontMaxPx, num(p.size, policy.fontMinPx)));
        const align = p.align === 'center' || p.align === 'right' ? p.align : 'left';
        const textColor = p.color === undefined ? '#000000' : p.color;
        if (typeof textColor !== 'string' || !textColor.trim()) { omit('Unsupported text color'); break; }
        plan.ops.push({ kind: 'text', ...raster, ref, scale: scaleFor(size, raster), text: String(p.text ?? ''), x: num(p.x, 0), y: num(p.y, 0),
          box: box > 0 ? box : undefined, size: fontSize, color: color(textColor) ?? textColor, align, lineHeight: policy.lineHeight });
        break;
      }
      case 'file.placeEmbedded': {
        const asset = typeof p.path === 'string' && p.path.startsWith('asset:') ? p.path.slice(6) : '';
        const source = asset && Object.hasOwn(assets, asset) ? assets[asset] : undefined;
        if (!validSize(source)) { omit('Missing embedded image asset'); break; }
        const scale = num(p.scale, 100) / 100;
        const width = source.width * scale, height = source.height * scale;
        const x = num(Array.isArray(p.center) ? p.center[0] : undefined, size.width / 2);
        const y = num(Array.isArray(p.center) ? p.center[1] : undefined, size.height / 2);
        const dest = scaleRect([x - width / 2, y - height / 2, width, height], scaleFor(size, raster));
        plan.ops.push({ kind: 'place', ...raster, ref, asset, dest, size: source });
        break;
      }
      case 'layer.removeBackground':
        plan.ops.push({ kind: 'background', ...raster, ref, tolerance: policy.tolerance });
        break;
      case 'file.export.quickExport': {
        const format = p.format === 'jpg' ? 'jpeg' : p.format;
        if (format !== 'png' && format !== 'jpeg' && format !== 'webp') { omit('Unsupported export format'); break; }
        plan.export = typeof p.quality === 'number' ? { format, quality: p.quality } : { format };
        break;
      }
      default:
        omit('Unsupported PhotoCraft command parameters');
    }
  }
  plan.outW = raster.width;
  plan.outH = raster.height;
  plan.status = statusFor(plan, policy, locale);
  return plan;
}

export interface PhotoCanvas2D<Image> extends AdjustCanvas<Image> {
  fillStyle: unknown;
  font: string;
  textAlign: string;
  fillRect(x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): { width: number };
  getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
  putImageData(pixels: { data: Uint8ClampedArray }, x: number, y: number): void;
}
export type RenderSurface<Image> = { image: Image; ctx: PhotoCanvas2D<Image> };
export interface PhotoEngine {
  run(imageBytes: Uint8Array, steps: readonly PhotoStep[]): Uint8Array | Promise<Uint8Array>;
}
export type RenderSources<Image> = {
  original: Image;
  assets?: Readonly<Record<string, Image>>;
  // Each call must return a fresh transparent surface with default 2D state.
  createSurface(width: number, height: number): RenderSurface<Image>;
  engine?: {
    adapter: PhotoEngine;
    encode(image: Image): Uint8Array | Promise<Uint8Array>;
    decode(bytes: Uint8Array): (Size & { image: Image }) | Promise<Size & { image: Image }>;
  };
};

function setTextColor<Image>(ctx: PhotoCanvas2D<Image>, value: string): boolean {
  // Canvas ignores invalid assignments. Two distinct colors also accept a valid value
  // that normalizes to the first probe color.
  for (const probe of ['#000000', '#ffffff']) {
    ctx.fillStyle = probe;
    const before = ctx.fillStyle;
    ctx.fillStyle = value;
    if (ctx.fillStyle !== before) return true;
  }
  return false;
}

function textLines(text: string, fits: (text: string) => boolean): string[] {
  return text.split(/\r?\n/u).flatMap(paragraph => {
    const lines: string[] = [];
    let line = '';
    for (const word of paragraph.match(/\s+|\S+/gu) ?? []) {
      if (fits(line + word)) { line += word; continue; }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      if (!word.trim()) continue;
      if (fits(word)) { line = word; continue; }
      for (const character of word) {
        if (line && !fits(line + character)) { lines.push(line); line = ''; }
        line += character;
      }
    }
    lines.push(line.trimEnd());
    return lines;
  });
}

function removeSolidBackground<Image>(ctx: PhotoCanvas2D<Image>, width: number, height: number, tolerance: number): boolean {
  const corners: Point[] = [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]];
  const samples = corners.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data);
  const channels = [0, 1, 2, 3];
  if (channels.some(channel => {
    const values = samples.map(sample => sample[channel]!);
    return Math.max(...values) - Math.min(...values) > tolerance;
  })) return false;
  // A transparent background is already removed. Avoid erasing similarly colored foreground.
  if (samples.every(sample => sample[3] === 0)) return true;
  const target = channels.map(channel => samples.reduce((sum, sample) => sum + sample[channel]!, 0) / samples.length);
  const pixels = ctx.getImageData(0, 0, width, height);
  const total = width * height;
  const matches = (index: number) => {
    const offset = index * 4;
    if (offset + 3 >= pixels.data.length) return false;
    return channels.every(channel => Math.abs(pixels.data[offset + channel]! - target[channel]!) <= tolerance);
  };
  // 1. Flood-fill from the image boundary to clear outer background and seed foreground BFS.
  const visited = new Uint8Array(total);
  const outerBg = new Uint8Array(total);
  const fgReachable = new Uint8Array(total);
  const queue = new Uint32Array(total);
  const fgQueue = new Uint32Array(total);
  let head = 0, tail = 0, fgHead = 0, fgTail = 0;
  const enqueueBg = (index: number) => {
    if (visited[index]) return;
    if (matches(index)) {
      visited[index] = 1;
      outerBg[index] = 1;
      queue[tail++] = index;
    } else if (!fgReachable[index]) {
      fgReachable[index] = 1;
      fgQueue[fgTail++] = index;
    }
  };
  for (let x = 0; x < width; x++) { enqueueBg(x); enqueueBg((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { enqueueBg(y * width); enqueueBg(y * width + width - 1); }
  while (head < tail) {
    const index = queue[head++]!;
    pixels.data[index * 4 + 3] = 0;
    const x = index % width, y = Math.floor(index / width);
    if (x > 0) enqueueBg(index - 1);
    if (x + 1 < width) enqueueBg(index + 1);
    if (y > 0) enqueueBg(index - width);
    if (y + 1 < height) enqueueBg(index + width);
  }
  // 2. Flood-fill connected foreground (8-connected) from outer-background-adjacent pixels.
  //    Unreached non-matching pixels are isolated islands (e.g. text/print inside a white label).
  while (fgHead < fgTail) {
    const index = fgQueue[fgHead++]!;
    const x = index % width, y = Math.floor(index / width);
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        const next = ny * width + nx;
        if (!visited[next] && !fgReachable[next] && !matches(next)) {
          fgReachable[next] = 1;
          fgQueue[fgTail++] = next;
        }
      }
    }
  }
  const touchesOuterBg = (index: number) => {
    const x = index % width, y = Math.floor(index / width);
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        if (outerBg[ny * width + nx]) return true;
      }
    }
    return false;
  };
  // 3. Erase enclosed simple background holes (e.g. cup handle) that closely match target,
  //    contain no foreground islands, and border a solid foreground body (not a 1px outline),
  //    while preserving white labels and outlined white subjects.
  const tightTolerance = Math.floor(tolerance / 2);
  for (let start = 0; start < total; start++) {
    if (visited[start] || !matches(start)) continue;
    visited[start] = 1;
    let cHead = 0, cTail = 1;
    queue[0] = start;
    let touchesIsland = false;
    let touchesSolidBody = false;
    const sums = [0, 0, 0, 0];
    while (cHead < cTail) {
      const index = queue[cHead++]!;
      const offset = index * 4;
      for (const ch of channels) sums[ch]! += pixels.data[offset + ch]!;
      const x = index % width, y = Math.floor(index / width);
      const checkNeighbor = (next: number) => {
        if (visited[next]) return;
        if (matches(next)) {
          visited[next] = 1;
          queue[cTail++] = next;
        } else if (!fgReachable[next]) {
          touchesIsland = true;
        } else if (!touchesOuterBg(next)) {
          touchesSolidBody = true;
        }
      };
      if (x > 0) checkNeighbor(index - 1);
      if (x + 1 < width) checkNeighbor(index + 1);
      if (y > 0) checkNeighbor(index - width);
      if (y + 1 < height) checkNeighbor(index + width);
    }
    const meanMatchesTight = channels.every(ch => Math.abs(sums[ch]! / cTail - target[ch]!) <= tightTolerance);
    if (cTail > 1 && !touchesIsland && touchesSolidBody && meanMatchesTight) {
      for (let i = 0; i < cTail; i++) pixels.data[queue[i]! * 4 + 3] = 0;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return true;
}

/** Draw into fresh surfaces, then copy to an empty destination sized to plan.outW × plan.outH. */
export async function applyRender<Image>(ctx: PhotoCanvas2D<Image>, sources: RenderSources<Image>, plan: PhotoRenderPlan): Promise<RenderReport> {
  const report: RenderReport = {
    ok: plan.ok, reason: plan.reason, status: plan.status, notes: [...plan.notes],
    skipped: plan.skipped.filter(item => item.reason !== engineReason),
    outW: plan.outW, outH: plan.outH, export: plan.export,
  };
  if (!plan.ok) return report;
  let current = sources.original;
  let size = plan.input;
  let pending: Array<{ ref: StepRef; detail?: string }> = [];
  const flushEngine = async () => {
    if (!pending.length) return;
    const group = pending;
    pending = [];
    const engine = sources.engine;
    if (engine) {
      try {
        const bytes = await engine.encode(current);
        const edited = await engine.decode(await engine.adapter.run(bytes, group.map(item => item.ref.step)));
        if (!validSize(edited) || edited.width !== size.width || edited.height !== size.height) throw new Error('Engine changed the image size');
        current = edited.image;
        return;
      } catch {
        report.skipped.push(...group.map(({ ref, detail }) => skip(ref, `${detail ? detail + ' — ' : ''}PhotoCraft engine failed — skipped, the rest applied`)));
        return;
      }
    }
    report.skipped.push(...group.map(({ ref, detail }) => skip(ref, detail ? `${detail} — ${engineReason}` : engineReason)));
  };
  const draw = (target: PhotoCanvas2D<Image>, image: Image, src: Rect, dest: Rect) => target.drawImage(image, ...src, ...dest);
  try {
    for (const op of plan.ops) {
      if (op.kind === 'engine') { pending.push(...op.refs.map(ref => ({ ref }))); continue; }
      await flushEngine();
      if (op.kind === 'place' && (!sources.assets || !Object.hasOwn(sources.assets, op.asset) || sources.assets[op.asset] === undefined)) {
        report.skipped.push(skip(op.ref, 'Missing embedded image asset'));
        continue;
      }
      const next = sources.createSurface(op.width, op.height);
      const target = next.ctx;
      if (op.kind === 'copy') {
        if (op.background && op.background !== 'transparent') {
          target.fillStyle = op.background;
          target.fillRect(0, 0, op.width, op.height);
        }
        if (op.filter) target.filter = op.filter;
        if (op.radians !== undefined) {
          target.translate(op.width / 2, op.height / 2);
          // Canvas composes transforms in reverse order for points: rotate, then scale in output axes.
          if (op.outputScale && (op.outputScale[0] !== 1 || op.outputScale[1] !== 1)) target.scale(...op.outputScale);
          target.rotate(op.radians);
        }
        if (op.flip) target.scale(...op.flip);
        draw(target, current, op.src, op.dest);
      } else {
        draw(target, current, full(size), full(size));
        if (op.kind === 'place') {
          draw(target, sources.assets![op.asset]!, full(op.size), op.dest);
        } else if (op.kind === 'text') {
          if (!setTextColor(target, op.color)) {
            report.skipped.push(skip(op.ref, 'Unsupported text color'));
            continue;
          }
          if (op.scale[0] !== 1 || op.scale[1] !== 1) target.scale(...op.scale);
          target.font = `${op.size}px sans-serif`;
          target.textAlign = op.align;
          const lines = op.box === undefined ? op.text.split(/\r?\n/u)
            : textLines(op.text, line => target.measureText(line).width <= op.box!);
          for (const [index, line] of lines.entries()) {
            const y = op.y + index * op.size * op.lineHeight;
            if (op.box === undefined) target.fillText(line, op.x, y);
            else target.fillText(line, op.x, y, op.box);
          }
        } else if (!removeSolidBackground(target, op.width, op.height, op.tolerance)) {
          pending.push({ ref: op.ref, detail: appearsMulticolor });
          continue;
        }
      }
      current = next.image;
      size = { width: op.width, height: op.height };
    }
    await flushEngine();
    ctx.save();
    try {
      ctx.filter = 'none';
      draw(ctx, current, full(size), full(size));
    } finally { ctx.restore(); }
  } catch {
    report.ok = false;
    report.reason = 'Canvas could not render the photo';
  }
  report.skipped.sort((a, b) => a.index - b.index);
  report.status = statusFor(report, plan.policy, plan.locale);
  return report;
}

export type RenderHistory = {
  readonly original: { readonly name: string; readonly size: Size };
  readonly steps: readonly PhotoStep[];
  readonly redo: readonly PhotoStep[];
};
export function renderHistory(original: RenderHistory['original']): RenderHistory {
  return { original: { name: original.name, size: { ...original.size } }, steps: [], redo: [] };
}
export type HistoryAction = { type: 'add'; step: PhotoStep } | { type: 'undo' | 'redo' | 'reset' };
export function historyReducer(history: RenderHistory, action: HistoryAction): RenderHistory {
  switch (action.type) {
    case 'add': return { ...history, steps: [...history.steps, action.step], redo: [] };
    case 'undo': {
      const step = history.steps.at(-1);
      return step ? { ...history, steps: history.steps.slice(0, -1), redo: [...history.redo, step] } : history;
    }
    case 'redo': {
      const step = history.redo.at(-1);
      return step ? { ...history, steps: [...history.steps, step], redo: history.redo.slice(0, -1) } : history;
    }
    case 'reset': return { ...history, steps: [], redo: [] };
  }
}
export function editedName(name: string, format: Format = 'png'): string {
  return `${name.replace(/\.[^./\\]+$/u, '')}-edited.${format}`;
}

export type PhotoRenderEvent = {
  type: 'booth.photo-render.requested';
  imagePx: Size;
  steps: readonly PhotoStep[];
  assets?: PhotoAssets;
};
export function handlePhotoRenderEvent(event: PhotoRenderEvent, deps: { policy?: PhotoRenderPolicy; locale?: Locale } = {}): PhotoRenderPlan {
  const policy = deps.policy ?? photoRenderPolicy;
  if (event?.type === 'booth.photo-render.requested') return planRender(event.imagePx, event.steps, event.assets, policy, deps.locale);
  const plan = planRender({ width: 0, height: 0 }, [], {}, policy, deps.locale);
  plan.reason = 'Invalid event';
  plan.status = statusFor(plan, policy, plan.locale);
  return plan;
}
