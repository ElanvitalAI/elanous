import rawPolicy from '../../../../graphs/policies/booth-studio-promo.yaml';

/** Why a kit could not be made, in the words of the person: the link, a missing field, or too much text. */
export class PromoProblem extends Error {
  constructor(readonly reason: 'link' | 'missing' | 'fit') { super(`promo ${reason}`); }
}

export interface PromoFacts {
  event: string;
  dates: string;
  place: string;
  booth_no: string;
  line: string;
  link: string;
}
export type PromoStyle = 'picture-first' | 'type-first' | 'colour-blocks';
export interface PromoPiece {
  id: string;
  widthPx: number;
  heightPx: number;
  bleedMm: number;
  trimMm?: readonly [number, number];
}

type RawPiece = { id: string; width_mm?: number; height_mm?: number; width_px?: number; height_px?: number; print?: boolean };
const policy = rawPolicy as { print_dpi: number; bleed_mm: number; mm_per_inch: number; minimum_contrast: number; pieces: RawPiece[] };

/** Printed sheets include bleed on all four edges. */
export function promoPieces(): PromoPiece[] {
  return policy.pieces.map(piece => {
    if (piece.print && piece.width_mm && piece.height_mm) {
      const pixels = (mm: number) => Math.round((mm + 2 * policy.bleed_mm) * policy.print_dpi / policy.mm_per_inch);
      return { id: piece.id, widthPx: pixels(piece.width_mm), heightPx: pixels(piece.height_mm), bleedMm: policy.bleed_mm, trimMm: [piece.width_mm, piece.height_mm] };
    }
    if (!piece.width_px || !piece.height_px) throw new Error('Invalid promo piece size');
    return { id: piece.id, widthPx: piece.width_px, heightPx: piece.height_px, bleedMm: 0 };
  });
}

/** Wrap only at whitespace. An unfit word is reported instead of being cut. */
export function wrapPromoText(text: string, width: number, measure: (text: string) => number): string[] | null {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (measure(word) > width) return null;
    const next = current ? `${current} ${word}` : word;
    if (measure(next) > width) { lines.push(current); current = word; }
    else current = next;
  }
  if (current) lines.push(current);
  return lines;
}

function luminance(hex: string): number {
  if (!/^#[\da-f]{6}$/iu.test(hex)) throw new Error('Invalid colour');
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

export function promoContrast(a: string, b: string): number {
  const values = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (values[1]! + 0.05) / (values[0]! + 0.05);
}

/** Black or white always provides sufficient contrast against a solid colour. */
export function promoTextColor(background: string): string {
  const black = promoContrast('#000000', background);
  const white = promoContrast('#ffffff', background);
  const best = black >= white ? '#000000' : '#ffffff';
  if (Math.max(black, white) < policy.minimum_contrast) throw new Error('Insufficient contrast');
  return best;
}

import QRCode from 'qrcode-terminal/vendor/QRCode/index.js';
import qrLevels from 'qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel.js';
import type { BrandKit } from './brand-kit.js';

export const promoPolicy = rawPolicy;
export interface PromoDesign { facts: PromoFacts; style: PromoStyle; brand: BrandKit; image: CanvasImageSource; logo?: CanvasImageSource | null }
export interface PromoTextPlacement { text: string; x: number; y: number; width: number; size: number; font: string }
export interface PromoPaintResult { lines: PromoTextPlacement[]; qr: boolean; logo: boolean }

export function promoQr(link: string): boolean[][] {
  const encoded = new TextEncoder().encode(link);
  const qr = new QRCode(-1, qrLevels.M);
  qr.addData(Array.from(encoded, b => String.fromCharCode(b)).join(''));
  qr.make();
  return Array.from({ length: qr.getModuleCount() }, (_, y) => Array.from({ length: qr.getModuleCount() }, (_, x) => qr.isDark(y, x)));
}

function pictureSize(picture: CanvasImageSource): [number, number] {
  const image = picture as HTMLImageElement;
  return [image.naturalWidth || image.width, image.naturalHeight || image.height];
}

/** Paint using the same measurements for previews and full-size exports. */
export function paintPromo(canvas: HTMLCanvasElement, piece: PromoPiece, design: PromoDesign): PromoPaintResult {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const { width: w, height: h } = canvas;
  const scale = Math.min(w, h);
  const p = promoPolicy.layout;
  const margin = scale * p.margin_ratio;
  const pictureFirst = design.style === 'picture-first';
  const blocks = design.style === 'colour-blocks';
  const horizontal = w > h * 1.5;
  const imageW = horizontal ? w * p.image_fraction : w;
  const imageH = horizontal ? h : h * p.image_fraction;
  const imageX = horizontal && !pictureFirst ? w - imageW : 0;
  const imageY = !horizontal && !pictureFirst ? h - imageH : 0;
  ctx.fillStyle = design.brand.primary;
  ctx.fillRect(0, 0, w, h);
  ctx.save(); ctx.beginPath(); ctx.rect(imageX, imageY, imageW, imageH); ctx.clip();
  const [iw, ih] = pictureSize(design.image);
  if (!iw || !ih) throw new Error('Booth image unavailable');
  const cover = Math.max(imageW / iw, imageH / ih);
  ctx.drawImage(design.image, imageX + (imageW - iw * cover) / 2, imageY + (imageH - ih * cover) / 2, iw * cover, ih * cover);
  ctx.restore();
  const area = horizontal
    ? { x: pictureFirst ? imageW : 0, y: 0, w: w - imageW, h }
    : { x: 0, y: pictureFirst ? imageH : 0, w, h: h - imageH };
  const background = blocks ? (design.brand.secondary || design.brand.primary) : design.brand.primary;
  ctx.fillStyle = background; ctx.fillRect(area.x, area.y, area.w, area.h);
  ctx.fillStyle = promoTextColor(background); ctx.textBaseline = 'top';
  const innerW = area.w - margin * 2;
  const innerH = area.h - margin * 2;
  if (innerW <= 0 || innerH <= 0) throw new PromoProblem('fit');
  const copy = [design.facts.event, design.facts.dates, design.facts.place, design.facts.booth_no, design.facts.line].filter(Boolean);
  const qr = design.facts.link ? promoQr(design.facts.link) : null;
  const qrSize = qr ? Math.min(scale * p.qr_ratio, innerH * p.qr_ratio * 2) : 0;
  let planned: PromoTextPlacement[] | undefined;
  for (let factor = 1; factor >= p.min_font_ratio / p.title_ratio; factor *= 0.92) {
    const title = scale * p.title_ratio * factor;
    const body = scale * p.body_ratio * factor;
    let y = area.y + margin;
    const lines: PromoTextPlacement[] = [];
    let fits = true;
    for (const [index, value] of copy.entries()) {
      const size = index === 0 ? title : body;
      const family = index === 0 ? design.brand.titleFont : design.brand.bodyFont;
      ctx.font = `${index === 0 ? 'bold' : 'normal'} ${size}px ${family ? JSON.stringify(family) + ', ' : ''}sans-serif`;
      const wrapped = wrapPromoText(value, innerW, text => ctx.measureText(text).width);
      if (!wrapped) { fits = false; break; }
      for (const text of wrapped) {
        lines.push({ text, x: area.x + margin, y, width: ctx.measureText(text).width, size, font: ctx.font });
        y += size * p.line_height;
      }
      y += scale * p.gap_ratio * factor;
    }
    if (fits && y + (qr ? qrSize + margin : 0) <= area.y + area.h - margin) { planned = lines; break; }
  }
  if (!planned) throw new PromoProblem('fit');
  for (const line of planned) {
    ctx.font = line.font;
    ctx.fillText(line.text, line.x, line.y);
  }
  if (qr) {
    const quiet = p.qr_quiet_modules;
    const unit = qrSize / (qr.length + quiet * 2);
    const x = area.x + margin, y = area.y + area.h - margin - qrSize;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(x, y, qrSize, qrSize);
    ctx.fillStyle = '#000000';
    qr.forEach((row, iy) => row.forEach((dark, ix) => { if (dark) ctx.fillRect(x + (ix + quiet) * unit, y + (iy + quiet) * unit, unit + 0.1, unit + 0.1); }));
  }
  // The logo stands on its own white plate in the corner of the booth picture, so it reads on any colour.
  const [lw, lh] = design.logo ? pictureSize(design.logo) : [0, 0];
  if (design.logo && lw && lh) {
    const pad = scale * p.logo_pad_ratio;
    const size = Math.min(scale * p.logo_ratio / lh, imageW * p.logo_width_fraction / lw);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(imageX + margin, imageY + margin, lw * size + pad * 2, lh * size + pad * 2);
    ctx.drawImage(design.logo, imageX + margin + pad, imageY + margin + pad, lw * size, lh * size);
  }
  return { lines: planned, qr: Boolean(qr), logo: Boolean(design.logo && lw && lh) };
}
