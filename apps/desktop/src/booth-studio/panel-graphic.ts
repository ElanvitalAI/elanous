import boothStudioPack from '../../../../graphs/policies/booth-studio.yaml';
import { formPolicy } from './booth-forms.js';
import type { PanelGeometry } from './booth-model.js';
import { t, type BoothLocale } from './booth-strings.js';
import { crc32 } from '../../../../src/llm/bedrock-eventstream.js';
import { brandColors, graphicPolicy as policy, resolveBrandFont, type BrandKit, type FontProbe } from './brand-kit.js';
import { layoutPanelText, panelAlignment, panelTextPolicy, wordsShare, type Alignment, type MeasureText, type TextLayout } from './panel-text.js';

type Size = readonly [number, number];
export type PanelCopy = { title: string; subtitle: string; body: string };
export type GenerateImage = (prompt: string, size: Size) => Promise<Blob | undefined>;
type Rect = { x: number; y: number; width: number; height: number };
const mmPerMetre = 1000;
const mmPerInch = 25.4;

export function printFormat(sizeM: Size) {
  return panelPrintFormat(sizeM, true);
}

function panelPrintFormat(sizeM: Size, enforcePrintLimit: boolean) {
  if (sizeM.some(value => !Number.isFinite(value) || value <= 0)) throw new RangeError('Invalid panel size');
  const { bleedMm } = policy.print;
  const trimMm: Size = [Math.round(sizeM[0] * mmPerMetre), Math.round(sizeM[1] * mmPerMetre)];
  const sheetMm: Size = [trimMm[0] + 2 * bleedMm, trimMm[1] + 2 * bleedMm];
  const toPxAt = ([width, height]: Size, density: number): Size => [Math.round(width * density / mmPerInch), Math.round(height * density / mmPerInch)];
  let dpi = policy.print.dpi;
  while (enforcePrintLimit && dpi >= formPolicy.min_print_dpi) {
    const [width, height] = toPxAt(sheetMm, dpi);
    if (width <= policy.print.maxEdgePx && height <= policy.print.maxEdgePx && width * height <= policy.print.maxPixels) break;
    dpi--;
  }
  const toPx = (size: Size): Size => toPxAt(size, dpi);
  const sheetPx = toPx(sheetMm);
  if (trimMm.some(value => value <= 0) || (enforcePrintLimit && (dpi < formPolicy.min_print_dpi || sheetPx.some(value => value > policy.print.maxEdgePx)
      || sheetPx[0] * sheetPx[1] > policy.print.maxPixels))) throw new RangeError('Unsupported print size');
  return { trimMm, bleedMm, dpi, sheetMm, trimPx: toPx(trimMm), sheetPx };
}

export type PrintFormat = ReturnType<typeof printFormat>;
export interface PsdPrintLimits {
  readonly maxPixels: number;
  readonly maxEdgePx: number;
  readonly minDpi: number;
}
export type PsdPrintFormat = PrintFormat & { readonly downscaled: boolean };
export type PsdPlan = { readonly plan: GraphicLayout; readonly downscaled: boolean };

export function psdPrintLimits(): PsdPrintLimits {
  const pc = (boothStudioPack as { photocraft: { max_pixels: number; max_edge_px: number; min_dpi: number } }).photocraft;
  return { maxPixels: pc.max_pixels, maxEdgePx: pc.max_edge_px, minDpi: pc.min_dpi };
}

/** The print files of a whole booth. A large floor gets a coarser file: one face must not stop the export of all others. */
export function exportPrintFormat(size: Size): PsdPrintFormat | undefined {
  const { export_min_dpi: minDpi } = (boothStudioPack as { photocraft: { export_min_dpi: number } }).photocraft;
  return psdPrintFormat(size, { ...psdPrintLimits(), minDpi });
}

/** Faces whose print file is coarser than a printer usually asks for. The person hears of it before the file goes out. */
export function coarsePrints(panels: readonly { readonly id: string; readonly size: Size }[]): { id: string; dpi: number }[] {
  const { minDpi } = psdPrintLimits();
  return panels.flatMap(({ id, size }) => { const dpi = exportPrintFormat(size)?.dpi; return dpi && dpi < minDpi ? [{ id, dpi }] : []; });
}

export function psdPrintFormat(source: Size | PrintFormat, limits: PsdPrintLimits = psdPrintLimits()): PsdPrintFormat | undefined {
  if (!Number.isFinite(limits.maxPixels) || limits.maxPixels <= 0
      || !Number.isFinite(limits.maxEdgePx) || limits.maxEdgePx <= 0
      || !Number.isFinite(limits.minDpi) || limits.minDpi <= 0) return undefined;
  let trimMm: Size;
  let bleedMm: number;
  let sheetMm: Size;
  let baseDpi: number;
  const withinLimit = ([width, height]: Size) =>
    width <= limits.maxEdgePx && height <= limits.maxEdgePx && width * height <= limits.maxPixels;
  if ('trimMm' in source) {
    ({ trimMm, bleedMm, sheetMm, dpi: baseDpi } = source);
    if (source.sheetPx[0] > 0 && source.sheetPx[1] > 0 && withinLimit(source.sheetPx)) {
      return { ...source, downscaled: false };
    }
  } else {
    if (source.some(value => !Number.isFinite(value) || value <= 0)) throw new RangeError('Invalid panel size');
    ({ dpi: baseDpi, bleedMm } = policy.print);
    trimMm = [Math.round(source[0] * mmPerMetre), Math.round(source[1] * mmPerMetre)];
    if (trimMm.some(value => value <= 0)) return undefined;
    sheetMm = [trimMm[0] + 2 * bleedMm, trimMm[1] + 2 * bleedMm];
  }
  const toPx = ([width, height]: Size, dpi: number): Size => [Math.round(width * dpi / mmPerInch), Math.round(height * dpi / mmPerInch)];
  const baseSheetPx = toPx(sheetMm, baseDpi);
  if (baseSheetPx[0] > 0 && baseSheetPx[1] > 0 && withinLimit(baseSheetPx)) {
    return { trimMm, bleedMm, dpi: baseDpi, sheetMm, trimPx: toPx(trimMm, baseDpi), sheetPx: baseSheetPx, downscaled: false };
  }
  const floorDpi = Math.max(1, Math.ceil(limits.minDpi));
  let lo = floorDpi;
  let hi = Math.floor(baseDpi) - 1;
  if (lo > hi || !withinLimit(toPx(sheetMm, lo))) return undefined;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (withinLimit(toPx(sheetMm, mid))) lo = mid;
    else hi = mid - 1;
  }
  const sheetPx = toPx(sheetMm, lo);
  if (sheetPx[0] <= 0 || sheetPx[1] <= 0) return undefined;
  return { trimMm, bleedMm, dpi: lo, sheetMm, trimPx: toPx(trimMm, lo), sheetPx, downscaled: true };
}

export function psdPlan(plan: GraphicLayout, limits?: PsdPrintLimits): PsdPlan | undefined {
  const format = psdPrintFormat(plan.print, limits);
  if (!format) return undefined;
  if (!format.downscaled) return { plan, downscaled: false };
  const { downscaled: _, ...print } = format;
  return { plan: { ...plan, print }, downscaled: true };
}

export function panelPsdFileName(panelId: string, print: Pick<PrintFormat, 'trimMm' | 'dpi'>): string {
  return `${panelId}-${print.trimMm.join('x')}mm-${print.dpi}dpi.psd`;
}

export function previewSize([width, height]: Size): Size {
  const scale = policy.previewLongPx / Math.max(width, height);
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

export type GraphicBackground =
  | { kind: 'gradient' }
  | { kind: 'solid' }
  | { kind: 'image'; image: Blob }
  | { kind: 'failed' };

export async function generatePanelBackground(kit: BrandKit, size: Size, generateImage?: GenerateImage): Promise<GraphicBackground> {
  if (!generateImage) return { kind: 'solid' };
  try {
    const colors = brandColors(kit).join(', ');
    const image = await generateImage(policy.backgroundPrompt.replace('{colors}', colors), size);
    if (!image) return { kind: 'solid' };
    return image.size && image.type.startsWith('image/') ? { kind: 'image', image } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

export function layoutGraphic(surface: Size | PanelGeometry, kit: BrandKit, copy: PanelCopy, measure: MeasureText, probe: FontProbe, psdOnly = false, panelKind?: string) {
  // Lay out in local wall coordinates. The renderer rotates the mesh once about Y.
  const sizeM = 'size' in surface ? surface.size : surface;
  const kind: string | undefined = 'kind' in surface ? surface.kind : panelKind;
  const alignment: Alignment = kind ? panelAlignment(kind) : sizeM[1] / sizeM[0] >= panelTextPolicy().wallAspectThreshold ? 'left' : 'center';
  const print = panelPrintFormat(sizeM, !psdOnly);
  const [width, height] = previewSize(print.trimMm);
  const inset = Math.min(width, height) * policy.safeRatio;
  const safe: Rect = { x: inset, y: inset, width: width - 2 * inset, height: height - 2 * inset };
  const logo: Rect | null = kit.logoPath ? { ...safe, height: safe.height * policy.logoHeightRatio } : null;
  const layers: Array<{ role: keyof PanelCopy; rect: Rect; family: string; layout: TextLayout }> = [];
  const notices = new Set<'fallbackFont' | 'shrink' | 'overflow'>();
  const textPolicy = panelTextPolicy();
  const roles = (Object.keys(policy.textHeightWeights) as Array<keyof PanelCopy>).filter(role => copy[role].trim());
  const totalWeight = roles.reduce((sum, role) => sum + policy.textHeightWeights[role], 0);
  // On a wall the words start below the name board, which hides the top of the back wall from the corner view.
  const share = wordsShare(sizeM[1]);
  const start = share < 1 ? Math.max(safe.y, height * policy.wallTopClearM / sizeM[1]) : safe.y;
  const bottom = Math.min(safe.y + safe.height, height * share);
  if (logo && start > safe.y) { logo.y = start; logo.height = Math.min(logo.height, (bottom - start) * 0.4); }
  const textHeight = bottom - start - (logo?.height ?? 0);
  let y = start + (logo?.height ?? 0);
  for (const role of roles) {
    const band = textHeight * policy.textHeightWeights[role] / totalWeight;
    const rect = { x: safe.x, y, width: safe.width, height: band };
    y += band;
    const weight = role === 'title' ? 'bold' : 'normal';
    const requested = role === 'title' ? kit.titleFont : kit.bodyFont;
    const { family, fallback } = resolveBrandFont(requested, copy[role], weight, probe);
    if (fallback) notices.add('fallbackFont');
    if (Array.from(copy[role]).length > textPolicy.maxCharacters) {
      notices.add('overflow');
      continue;
    }
    const longPx = Math.max(rect.width, rect.height);
    const fontMaxPx = Math.min(textPolicy.fontMaxPx, Math.floor(rect.height / textPolicy.lineHeight));
    const layout = layoutPanelText({ text: copy[role], panelSizeM: [rect.width, rect.height], weight, alignment }, measure, {
      ...textPolicy, canvasLongPx: longPx, marginRatio: 0, clearHeightM: 0,
      fontMaxPx, fontFamilies: family === 'sans-serif' ? [family] : [family, 'sans-serif'],
    });
    if (!layout.ok) {
      notices.add('overflow');
      continue;
    }
    if (layout.fontSize < fontMaxPx) notices.add('shrink');
    if (layout.notes.includes('shortened')) notices.add('overflow');
    layers.push({ role, rect, family, layout });
  }
  return { print, width, height, safe, logo, layers, notices: [...notices] };
}

export function panelMemo(locale: BoothLocale, panel: PanelGeometry, plan: GraphicLayout) {
  const [w, h] = plan.print.trimMm;
  return t(locale, 'canvas.panel.dimensions', {
    panel: t(locale, 'canvas.panel.long.' + panel.kind), w: w / mmPerMetre, h: h / mmPerMetre,
  });
}

export type GraphicLayout = ReturnType<typeof layoutGraphic>;

// Chromium encodes canvas PNGs at 96 dpi. Replace the density chunk with the print policy.
export function printPngDensity(bytes: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  const name = new TextEncoder().encode('pHYs');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signatureLength = 8;
  const chunkOverhead = 12;
  const ihdrEnd = signatureLength + chunkOverhead + 13;
  if (bytes.length < ihdrEnd || view.getUint32(0) !== 0x89504e47 || view.getUint32(12) !== 0x49484452) {
    throw new Error('Invalid canvas PNG');
  }
  const density = new Uint8Array(9 + chunkOverhead);
  const data = new DataView(density.buffer);
  const pixelsPerMetre = Math.round(dpi * mmPerMetre / mmPerInch);
  data.setUint32(0, 9);
  density.set(name, 4);
  data.setUint32(8, pixelsPerMetre);
  data.setUint32(12, pixelsPerMetre);
  density[16] = 1; // PNG pHYs unit: metre
  data.setUint32(17, crc32(density.subarray(4, 17)));
  const chunks = [bytes.subarray(0, ihdrEnd), density];
  for (let offset = ihdrEnd; offset + chunkOverhead <= bytes.length;) {
    const end = offset + view.getUint32(offset) + chunkOverhead;
    if (end > bytes.length) throw new Error('Invalid canvas PNG chunk');
    if (view.getUint32(offset + 4) !== 0x70485973) chunks.push(bytes.subarray(offset, end));
    offset = end;
  }
  const output = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

export const backgroundStatusKey = (background: Pick<GraphicBackground, 'kind'>): string => `brand.source.${background.kind}`;

export async function deliverPanelGraphic(
  background: Pick<GraphicBackground, 'kind'>,
  encode: () => Promise<Blob>,
  deliver: (png: Blob) => void | Promise<void>,
): Promise<boolean> {
  if (background.kind === 'failed') return false;
  await deliver(await encode());
  return true;
}
