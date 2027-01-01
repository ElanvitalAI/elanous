/**
 * DESIGN-LOGO-ON-A-PHOTO — perspective-warp an original image file onto a 4-corner quad using sharp.
 * Used for PNG/SVG/HTML export so exported images match the canvas preview pixel-for-pixel.
 */
import type sharp from 'sharp';
import { computeHomography, quadBounds, type DesignBlendMode, type DesignQuad } from './perspective-quad.js';

export interface WarpedLayer {
  readonly png: Buffer;
  readonly dataUrl: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly blend: DesignBlendMode;
}

type SharpFn = typeof sharp;

const DATA_URL_RE = /^data:image\/[^;]+;base64,([A-Za-z0-9+/=]+)$/u;

export function sharpBlendMode(blend: DesignBlendMode | undefined): 'over' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' {
  switch (blend) {
    case 'multiply': return 'multiply';
    case 'screen': return 'screen';
    case 'overlay': return 'overlay';
    case 'darken': return 'darken';
    case 'lighten': return 'lighten';
    default: return 'over';
  }
}

export async function warpImageToQuad(
  sharpFn: SharpFn,
  imageSrc: string,
  corners: DesignQuad,
  opts: { readonly opacity?: number; readonly blend?: DesignBlendMode; readonly scale?: number } = {},
): Promise<WarpedLayer | null> {
  const match = DATA_URL_RE.exec(imageSrc);
  if (!match) return null;
  const srcBuf = Buffer.from(match[1]!, 'base64');
  const { data: src, info } = await sharpFn(srcBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const srcW = info.width;
  const srcH = info.height;
  if (srcW <= 0 || srcH <= 0) return null;

  const scale = opts.scale ?? 1;
  const opacity = opts.opacity === undefined ? 1 : Math.max(0, Math.min(1, opts.opacity));
  const bounds = quadBounds(corners);
  const left = Math.floor(bounds.x);
  const top = Math.floor(bounds.y);
  const width = Math.max(1, Math.ceil(bounds.x + bounds.w) - left);
  const height = Math.max(1, Math.ceil(bounds.y + bounds.h) - top);

  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const dstQuad: DesignQuad = [
    { x: (corners[0].x - left) * scale, y: (corners[0].y - top) * scale },
    { x: (corners[1].x - left) * scale, y: (corners[1].y - top) * scale },
    { x: (corners[2].x - left) * scale, y: (corners[2].y - top) * scale },
    { x: (corners[3].x - left) * scale, y: (corners[3].y - top) * scale },
  ];
  const srcQuad: DesignQuad = [
    { x: 0, y: 0 },
    { x: srcW, y: 0 },
    { x: srcW, y: srcH },
    { x: 0, y: srcH },
  ];
  const inv = computeHomography(dstQuad, srcQuad);
  if (!inv) return null;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = inv;

  const out = Buffer.alloc(outW * outH * 4);
  for (let py = 0; py < outH; py += 1) {
    const dy = py + 0.5;
    for (let px = 0; px < outW; px += 1) {
      const dx = px + 0.5;
      const denom = h6 * dx + h7 * dy + 1;
      if (Math.abs(denom) < 1e-8) continue;
      const u = (h0 * dx + h1 * dy + h2) / denom;
      const v = (h3 * dx + h4 * dy + h5) / denom;
      if (u < 0 || u >= srcW || v < 0 || v >= srcH) continue;

      const x0 = Math.floor(u - 0.5);
      const y0 = Math.floor(v - 0.5);
      const fx = u - 0.5 - x0;
      const fy = v - 0.5 - y0;
      const cx0 = Math.max(0, Math.min(srcW - 1, x0));
      const cx1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
      const cy0 = Math.max(0, Math.min(srcH - 1, y0));
      const cy1 = Math.max(0, Math.min(srcH - 1, y0 + 1));

      const i00 = (cy0 * srcW + cx0) * 4;
      const i10 = (cy0 * srcW + cx1) * 4;
      const i01 = (cy1 * srcW + cx0) * 4;
      const i11 = (cy1 * srcW + cx1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const outIdx = (py * outW + px) * 4;
      out[outIdx] = Math.round(src[i00]! * w00 + src[i10]! * w10 + src[i01]! * w01 + src[i11]! * w11);
      out[outIdx + 1] = Math.round(src[i00 + 1]! * w00 + src[i10 + 1]! * w10 + src[i01 + 1]! * w01 + src[i11 + 1]! * w11);
      out[outIdx + 2] = Math.round(src[i00 + 2]! * w00 + src[i10 + 2]! * w10 + src[i01 + 2]! * w01 + src[i11 + 2]! * w11);
      const alpha = src[i00 + 3]! * w00 + src[i10 + 3]! * w10 + src[i01 + 3]! * w01 + src[i11 + 3]! * w11;
      out[outIdx + 3] = Math.round(alpha * opacity);
    }
  }

  const png = await sharpFn(out, { raw: { width: outW, height: outH, channels: 4 } }).png().toBuffer();
  return {
    png,
    dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    left,
    top,
    width,
    height,
    blend: opts.blend ?? 'normal',
  };
}
